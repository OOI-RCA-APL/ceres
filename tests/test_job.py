from collections.abc import AsyncIterator
from contextlib import asynccontextmanager
from typing import TYPE_CHECKING, ClassVar

import pytest

from ceres import Component, Engine, action
from ceres.config import Config, JobConfig
from ceres.data import validate
from ceres.engine import ReloadSettingsChange
from tests.testing import wait_for_condition

if TYPE_CHECKING:
    from pathlib import Path


class Target(Component):
    calls: ClassVar[list[str]] = []

    @action
    async def ping(self) -> None:
        Target.calls.append(str(self.system.address))


class Caller(Target):
    pass


PROJECT = """
database: {type: sqlite, path: %s}
components:
  - name: caller
    class: tests.test_job:Caller
    jobs:
      - {call: ping, schedule: 1s}
      - {name: child, component: target, call: ping, schedule: 1s}
      - {name: sibling, component: "@other", call: ping, schedule: 1s}
    components:
      - {name: target, class: tests.test_job:Target}
  - name: other
    class: tests.test_job:Target
"""


@asynccontextmanager
async def _running(directory: Path) -> AsyncIterator[Engine]:
    path = directory / "ceres.yaml"
    path.write_text(PROJECT % (directory / "records.sqlite"))
    engine = Engine()
    await engine.load(path, checks=())
    engine.start()
    try:
        yield engine
    finally:
        await engine.stop()


async def test_a_job_calls_its_own_component_a_child_or_any_address(tmp_path: Path) -> None:
    Target.calls.clear()

    async with _running(tmp_path) as engine:
        await wait_for_condition("the engine starts", engine._started.is_set, 30)
        caller = engine.get_component("@caller")
        assert caller is not None
        await caller.system.up()

        await wait_for_condition(
            "every job ran",
            lambda: {"@caller", "@caller.target", "@other"} <= set(Target.calls),
            30,
        )


async def test_an_engine_job_calls_the_component_it_names(tmp_path: Path) -> None:
    Target.calls.clear()

    async with _running(tmp_path) as engine:
        engine.jobs.add(
            validate(JobConfig, {"component": "other", "call": "ping", "schedule": "1s"})
        )

        await wait_for_condition("the engine job ran", lambda: "@other" in Target.calls, 30)


def test_an_engine_job_names_its_component() -> None:
    with pytest.raises(ValueError, match="needs the `component` it calls"):
        Engine().jobs.add(validate(JobConfig, {"call": "ping", "schedule": "1s"}))

    with pytest.raises(ValueError, match="needs the `component` it calls"):
        validate(Config, {"jobs": [{"call": "ping", "schedule": "1s"}]})


async def test_the_configuration_gives_the_engine_its_jobs_and_a_reload_replaces_them(
    tmp_path: Path,
) -> None:
    Target.calls.clear()

    async with _running(tmp_path) as engine:
        await wait_for_condition("the engine starts", engine._started.is_set, 30)
        path = tmp_path / "ceres.yaml"
        path.write_text(
            path.read_text() + "jobs:\n  - {component: other, call: ping, schedule: 1s}\n"
        )

        plan = await engine.reload(checks=(), silent=True)

        assert plan.changes == [ReloadSettingsChange(changed=["jobs"])]
        await wait_for_condition("the engine job ran", lambda: "@other" in Target.calls, 30)

        path.write_text(path.read_text().split("jobs:\n  - {component")[0])
        await engine.reload(checks=(), silent=True)

        assert engine.jobs.get_all() == []


def test_a_job_names_its_procedure_with_call() -> None:
    with pytest.raises(ValueError, match="`call: ping`"):
        validate(JobConfig, {"action": "ping", "schedule": "1s"})

    assert validate(JobConfig, {"call": "ping", "schedule": "1s"}).name == "ping"


def test_a_job_calling_a_missing_procedure_of_its_own_component_is_refused() -> None:
    with pytest.raises(ValueError, match="procedure 'missing' does not exist"):
        Target().system.jobs.add(validate(JobConfig, {"call": "missing", "schedule": "1s"}))
