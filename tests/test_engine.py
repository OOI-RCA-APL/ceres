import socket
from collections.abc import AsyncIterator
from contextlib import asynccontextmanager
from typing import TYPE_CHECKING, Any

import pytest
from pydantic import ValidationError, model_validator

from ceres.address import Address, AddressSelector
from ceres.component import Component, action
from ceres.config import Config, ConfigCheckType
from ceres.data import validate
from ceres.engine import (
    Engine,
    ReloadComponentAction,
    ReloadComponentChange,
    ReloadSettingsChange,
)
from ceres.error import (
    ComponentCombinedError,
    ConfigCombinedError,
    ConfigValidationError,
    ReloadConfigChangedError,
)
from ceres.project import Project
from ceres.reference import Ref, unref

if TYPE_CHECKING:
    from pathlib import Path


class JobbedComponent(Component):
    """A component with an action a configured job can call, so building it adds a job."""

    @action
    async def poke(self) -> None:
        pass


class BrokenComponent(Component):
    """A component whose creation always fails once it is attached to a tree."""

    @model_validator(mode="before")
    @classmethod
    def _explode_on_creation(cls, data: Any) -> Any:
        # Configuration validation checks the bare arguments, real creation passes the attach
        # context, so only the latter fails.
        if isinstance(data, dict) and data.get("__with_config__") is not None:
            raise RuntimeError("This component always fails to construct.")

        return data


def _config(component_names_to_classes: dict[str, str]) -> Config:
    return validate(
        Config,
        {
            "database": {"type": "sqlite"},
            "components": [
                {"name": name, "class": cls} for name, cls in component_names_to_classes.items()
            ],
        },
    )


async def test_first_load_fails_when_a_component_cannot_be_created() -> None:
    engine = Engine()
    config = _config({"broken": "tests.test_engine:BrokenComponent"})

    # Bypass the load-time checks so the apply-stage strictness itself is exercised.
    with pytest.raises(ComponentCombinedError):
        await engine.load(config, checks=())

    await engine.database.dispose()


async def test_reload_tolerates_a_component_that_cannot_be_created() -> None:
    engine = Engine()
    await engine.load(_config({"fine": "ceres.component:Component"}), checks=())

    # A reload that introduces a broken component logs the failure and keeps the engine alive.
    await engine.load(
        _config(
            {
                "fine": "ceres.component:Component",
                "broken": "tests.test_engine:BrokenComponent",
            }
        ),
        checks=(),
    )

    names = {component.system.address.name for component in engine.get_components()}
    assert "fine" in names
    assert "broken" not in names

    await engine.database.dispose()


async def test_engine_holds_a_forest_of_top_level_components() -> None:
    engine = Engine()
    await engine.load(
        _config({"alpha": "ceres.component:Component", "beta": "ceres.component:Component"}),
        checks=(),
    )

    addresses = {str(component.system.address) for component in engine.get_components()}
    assert addresses == {"@alpha", "@beta"}
    assert engine.get_component("@alpha") is not None
    assert engine.get_component("beta") is not None
    assert engine.get_component(None) is None

    await engine.database.dispose()


def test_engine_get_components_filters_across_the_forest() -> None:
    engine = Engine()
    alpha = Component(__with_name__="alpha")
    beta = Component(__with_name__="beta")
    alpha.system.attach(Component(__with_name__="child"))
    engine.attach(alpha)
    engine.attach(beta)

    def addresses(selector: str) -> set[str]:
        components = engine.get_components(AddressSelector(selector))
        return {str(component.system.address) for component in components}

    assert addresses("@alpha:all") == {"@alpha", "@alpha.child"}
    assert addresses("@alpha") == {"@alpha"}
    assert addresses(":all") == {"@alpha", "@alpha.child", "@beta"}


async def test_root_config_key_is_rejected_as_unknown() -> None:
    # `Config` forbids extra fields, so the removed `root` key fails like any unknown key.
    with pytest.raises(ValidationError, match="root"):
        validate(Config, {"root": {"components": []}})


async def test_top_level_component_names_must_be_unique() -> None:
    with pytest.raises(ValidationError, match="duplicate"):
        validate(
            Config,
            {"components": [{"name": "alpha"}, {"name": "alpha"}]},
        )


def test_get_component_resolves_absolute_addresses_across_top_level_trees() -> None:
    engine = Engine()
    alpha = Component(__with_name__="alpha")
    beta = Component(__with_name__="beta")
    child = Component(__with_name__="child")
    beta.system.attach(child)
    engine.attach(alpha)
    engine.attach(beta)

    assert alpha.system.get_component("@beta.child") is child
    assert child.system.get_component("@alpha") is alpha


def test_get_component_with_absolute_address_on_detached_system_stays_local() -> None:
    alpha = Component(__with_name__="alpha")

    assert alpha.system.get_component("@beta") is None
    assert alpha.system.get_component("@alpha") is alpha


async def test_engine_detach_clears_the_system_container() -> None:
    engine = Engine()
    alpha = Component(__with_name__="alpha")
    engine.attach(alpha)

    engine.detach(alpha)

    assert alpha.system.container is None
    assert engine.get_component("@alpha") is None


async def test_engine_reload_drops_removed_top_level_components() -> None:
    engine = Engine()
    await engine.load(
        _config({"alpha": "ceres.component:Component", "beta": "ceres.component:Component"}),
        checks=(),
    )

    await engine.load(_config({"alpha": "ceres.component:Component"}), checks=())

    addresses = {str(component.system.address) for component in engine.get_components()}
    assert addresses == {"@alpha"}
    assert engine.get_component("@alpha") is not None
    assert engine.get_component("@beta") is None

    await engine.database.dispose()


async def test_engine_reload_keeps_top_level_components_in_configured_order() -> None:
    engine = Engine()
    await engine.load(
        _config({"alpha": "ceres.component:Component", "beta": "ceres.component:Component"}),
        checks=(),
    )

    # Changing alpha's class recreates it, and gamma is new; both register after beta.
    await engine.load(
        _config(
            {
                "alpha": "tests.test_engine:JobbedComponent",
                "gamma": "ceres.component:Component",
                "beta": "ceres.component:Component",
            }
        ),
        checks=(),
    )

    addresses = [str(component.system.address) for component in engine.get_components()]
    assert addresses == ["@alpha", "@gamma", "@beta"]
    assert isinstance(engine.get_component("@alpha"), JobbedComponent)

    await engine.database.dispose()


class CrossTreeReferencer(Component):
    """A component holding a reference to a component in another top-level tree."""

    target: Ref[Component]


def _cross_tree_config(target: str) -> Config:
    return validate(
        Config,
        {
            "database": {"type": "sqlite"},
            "components": [
                {
                    "name": "alpha",
                    "class": "tests.test_engine:CrossTreeReferencer",
                    "arguments": {"target": target},
                },
                {
                    "name": "beta",
                    "class": "ceres.component:Component",
                    "components": [{"name": "x", "class": "ceres.component:Component"}],
                },
            ],
        },
    )


async def test_cross_tree_reference_resolves_on_strict_first_load() -> None:
    engine = Engine()
    await engine.load(_cross_tree_config("@beta.x"), checks=())

    alpha = engine.get_component("@alpha")
    target = engine.get_component("@beta.x")
    assert isinstance(alpha, CrossTreeReferencer)
    assert target is not None
    assert unref(alpha.target) is target

    await engine.database.dispose()


async def test_cross_tree_reference_passes_config_checks() -> None:
    # Trial creation with component checks enabled must resolve the cross-tree reference.
    await Config.load(_cross_tree_config("@beta.x"), checks=(ConfigCheckType.COMPONENTS,))


async def test_dangling_cross_tree_reference_fails_strict_first_load() -> None:
    engine = Engine()
    with pytest.raises(ComponentCombinedError):
        await engine.load(_cross_tree_config("@beta.missing"), checks=())

    await engine.database.dispose()


async def test_dangling_cross_tree_reference_fails_config_checks() -> None:
    with pytest.raises(ConfigCombinedError):
        await Config.load(_cross_tree_config("@beta.missing"), checks=(ConfigCheckType.COMPONENTS,))


def _unreachable_email(console: dict[str, str]) -> Config:
    # Nothing listens on a port the system just handed out and took back.
    with socket.socket() as listener:
        listener.bind(("127.0.0.1", 0))
        port = listener.getsockname()[1]

    email = {"host": "127.0.0.1", "port": port, "security": "none", "sender": "ceres@example.com"}
    return validate(Config, {"database": {"type": "sqlite"}, "console": console, "email": email})


async def test_email_needs_the_console_address() -> None:
    with pytest.raises(ValidationError, match="console.url"):
        _unreachable_email({})


async def test_the_email_check_reaches_the_mail_server() -> None:
    config = _unreachable_email({"url": "https://ceres.example.com"})

    with pytest.raises(ConfigCombinedError) as raised:
        await Config.load(config, checks=(ConfigCheckType.EMAIL,))

    [error] = raised.value.errors
    assert isinstance(error, ConfigValidationError)
    assert error.problems[0].location == ["email"]


async def test_an_unreachable_mail_server_does_not_stop_the_engine() -> None:
    engine = Engine()
    await engine.load(_unreachable_email({"url": "https://ceres.example.com"}))

    assert engine.config.email is not None

    await engine.database.dispose()


async def test_checking_a_configuration_logs_nothing_about_what_it_built(
    capsys: pytest.CaptureFixture[str],
) -> None:
    """A check builds every tree to prove it builds, and says nothing else about doing so."""
    config = validate(
        Config,
        {
            "database": {"type": "sqlite"},
            "components": [
                {
                    "name": "jobbed",
                    "class": "tests.test_engine:JobbedComponent",
                    "jobs": [{"name": "poke", "call": "poke", "schedule": "0 * * * *"}],
                }
            ],
        },
    )

    await Config.load(config, checks=(ConfigCheckType.COMPONENTS,))

    # Adding the job emits an event, and a check discards the tree that emitted it a
    # moment later, so nothing happened that anyone reading the verdict needs told.
    captured = capsys.readouterr()
    assert "job-added" not in captured.out + captured.err


async def test_engine_names_the_project_of_a_loaded_file(tmp_path: Path) -> None:
    path = _project(tmp_path, {"alpha": "ceres.component:Component"})
    async with _loaded(path) as engine:
        assert engine.project == Project(path)
        alpha = engine.get_component("alpha")

        # Each component configuration holds the project outside its comparison, so an
        # unchanged file reloads without rebuilding anything.
        plan = await engine.reload(checks=())
        assert plan.changes == []
        assert engine.get_component("alpha") is alpha


def _project(directory: Path, components: dict[str, str], title: str = "One") -> Path:
    """Write a configuration file naming `components` by class, its console titled `title`."""
    path = directory / "ceres.yaml"
    entries = "".join(f"  - {{name: {name}, class: '{cls}'}}\n" for name, cls in components.items())
    path.write_text(
        f"components:\n{entries or '  []\n'}"
        f"console:\n  title: {title}\n"
        f"database:\n  type: sqlite\n  path: {directory / 'records.sqlite'}\n"
    )
    return path


@asynccontextmanager
async def _loaded(path: Path) -> AsyncIterator[Engine]:
    engine = Engine()
    await engine.load(path, checks=())
    try:
        yield engine
    finally:
        if engine.server is not None:
            await engine.server.stop()

        await engine.database.dispose()


def _actions(changes: list[ReloadComponentChange]) -> list[tuple[str, str]]:
    return [(change.action, str(change.address)) for change in changes]


async def test_a_dry_run_reload_plans_without_changing_anything(tmp_path: Path) -> None:
    path = _project(
        tmp_path, {"alpha": "ceres.component:Component", "beta": "ceres.component:Component"}
    )
    async with _loaded(path) as engine:
        alpha = engine.get_component("alpha")
        _project(
            tmp_path,
            {"alpha": "tests.test_engine:JobbedComponent", "gamma": "ceres.component:Component"},
            title="Two",
        )

        plan = await engine.reload(checks=(), dry_run=True)

        assert not plan.applied
        assert plan.find(ReloadSettingsChange) == ReloadSettingsChange(changed=["console.title"])
        assert _actions(plan.components) == [
            (ReloadComponentAction.RECREATE, "@alpha"),
            (ReloadComponentAction.REMOVE, "@beta"),
            (ReloadComponentAction.CREATE, "@gamma"),
        ]
        assert plan.components[0].changed == ["class"]
        assert engine.get_component("alpha") is alpha
        assert engine.get_component("beta") is not None
        assert engine.get_component("gamma") is None
        assert engine.config.console.title == "One"


async def test_a_reload_answers_the_changes_it_made(tmp_path: Path) -> None:
    path = _project(tmp_path, {"alpha": "ceres.component:Component"})
    async with _loaded(path) as engine:
        _project(
            tmp_path,
            {"alpha": "ceres.component:Component", "broken": "tests.test_engine:BrokenComponent"},
        )

        plan = await engine.reload(checks=())

        assert plan.applied
        assert plan.failed
        [broken] = plan.components
        assert (broken.action, broken.address) == (ReloadComponentAction.CREATE, Address("@broken"))
        assert broken.errors != []
        assert engine.get_component("broken") is None


async def test_a_reload_refuses_a_file_changed_since_its_plan(tmp_path: Path) -> None:
    path = _project(tmp_path, {"alpha": "ceres.component:Component"})
    async with _loaded(path) as engine:
        _project(tmp_path, {"alpha": "ceres.component:Component"}, title="Two")
        plan = await engine.reload(checks=(), dry_run=True)
        _project(tmp_path, {"alpha": "ceres.component:Component"}, title="Three")

        with pytest.raises(ReloadConfigChangedError):
            await engine.reload(checks=(), fingerprint=plan.fingerprint)

        assert engine.config.console.title == "One"

        _project(tmp_path, {"alpha": "ceres.component:Component"}, title="Two")
        applied = await engine.reload(checks=(), fingerprint=plan.fingerprint)
        assert applied.changes == plan.changes
        assert engine.config.console.title == "Two"


async def test_engine_has_no_project_for_a_mapping() -> None:
    engine = Engine()
    await engine.load(_config({}), checks=())
    assert engine.project is None
    await engine.database.dispose()
