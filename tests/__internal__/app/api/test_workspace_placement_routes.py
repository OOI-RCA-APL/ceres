import pytest

from ceres import Engine
from ceres.__internal__.app.handlers.workspaces import (
    create_workspace,
    delete_workspace,
    get_workspace,
    get_workspaces,
    update_workspace,
)
from ceres.__internal__.app.shared import Actor
from ceres.address import Address
from ceres.config import ComponentAccessLevel, Config
from ceres.data import validate
from ceres.error import NotFoundError, NotPermittedError
from ceres.permission import PermissionTargetType, UserPermission
from ceres.user import User
from ceres.workspace import Workspace, WorkspaceEditCreate, WorkspaceFilter


async def _build_engine(access: str | None = None, secret: bool = False) -> Engine:
    engine = Engine()
    await engine.database.migrate()
    component: dict[str, object] = {"name": "rig", "class": "ceres.component:Component"}
    if access is not None:
        component["access"] = access

    components: list[dict[str, object]] = [component]
    if secret:
        components.append(
            {"name": "secret", "class": "ceres.component:Component", "access": "deny"}
        )

    await engine.load(validate(Config, {"components": components}), checks=())
    return engine


def _widget_layout(**overrides: object) -> dict[str, object]:
    """Build a one-widget layout pointing at `@secret`, which no test user may view."""
    widget: dict[str, object] = {
        "id": "w1",
        "type": "button",
        "name": "Peek",
        "address": "@secret",
        "action": "peek",
        "width": 60,
    }
    widget.update(overrides)
    return {"layout": [{"widgets": [widget]}]}


async def _create_user(engine: Engine, username: str, admin: bool = False) -> User:
    return await engine.database.users.create(
        User.Create(username=username, email=f"{username}@test.com", password="hashed", admin=admin)
    )


async def _grant(engine: Engine, user: User, target: str, level: ComponentAccessLevel) -> None:
    await engine.database.user_permissions.create(
        UserPermission.Create(
            user_id=user.id,
            target_type=PermissionTargetType.COMPONENT,
            target=target,
            level=level,
        )
    )


async def test_view_access_creates_a_private_workspace() -> None:
    engine = await _build_engine()
    user = await _create_user(engine, "viewer")
    await _grant(engine, user, "@rig", ComponentAccessLevel.VIEW)

    created = await create_workspace(
        engine=engine,
        actor=Actor(user=user, unrestricted=False),
        user=user,
        workspace=Workspace.Create(name="scratch", scope=Address("@rig"), owner_id=user.id),
    )

    assert created.owner_id == user.id

    await engine.database.dispose()


async def test_view_access_cannot_create_a_shared_workspace() -> None:
    engine = await _build_engine()
    user = await _create_user(engine, "viewer")
    await _grant(engine, user, "@rig", ComponentAccessLevel.VIEW)

    with pytest.raises(NotPermittedError):
        await create_workspace(
            engine=engine,
            actor=Actor(user=user, unrestricted=False),
            user=user,
            workspace=Workspace.Create(name="team", scope=Address("@rig")),
        )

    await engine.database.dispose()


async def test_a_caller_cannot_create_a_workspace_owned_by_somebody_else() -> None:
    engine = await _build_engine()
    user = await _create_user(engine, "viewer")
    other = await _create_user(engine, "other")
    await _grant(engine, user, "@rig", ComponentAccessLevel.VIEW)

    with pytest.raises(NotPermittedError):
        await create_workspace(
            engine=engine,
            actor=Actor(user=user, unrestricted=False),
            user=user,
            workspace=Workspace.Create(name="theirs", scope=Address("@rig"), owner_id=other.id),
        )

    await engine.database.dispose()


async def test_private_workspace_is_hidden_from_a_manager_of_the_same_component() -> None:
    engine = await _build_engine()
    owner = await _create_user(engine, "owner")
    manager = await _create_user(engine, "manager")
    await _grant(engine, owner, "@rig", ComponentAccessLevel.VIEW)
    await _grant(engine, manager, "@rig", ComponentAccessLevel.MANAGE)

    private = await engine.workspaces.create(
        Workspace.Create(name="scratch", scope=Address("@rig"), owner_id=owner.id)
    )

    with pytest.raises(NotFoundError):
        await get_workspace(
            engine=engine,
            actor=Actor(user=manager, unrestricted=False),
            user=manager,
            id=private.id,
        )

    await engine.database.dispose()


async def test_private_workspace_is_absent_from_admin_listings() -> None:
    engine = await _build_engine()
    owner = await _create_user(engine, "owner")
    admin = await _create_user(engine, "admin", admin=True)
    await _grant(engine, owner, "@rig", ComponentAccessLevel.VIEW)

    private = await engine.workspaces.create(
        Workspace.Create(name="scratch", scope=Address("@rig"), owner_id=owner.id)
    )

    listed = await get_workspaces(
        engine=engine,
        actor=Actor(user=admin, unrestricted=False),
        user=admin,
        filter=WorkspaceFilter(),
    )

    assert private.id not in {current.id for current in listed}

    await engine.database.dispose()


async def test_owner_sees_their_own_private_workspace_in_listings() -> None:
    engine = await _build_engine()
    owner = await _create_user(engine, "owner")
    await _grant(engine, owner, "@rig", ComponentAccessLevel.VIEW)

    private = await engine.workspaces.create(
        Workspace.Create(name="scratch", scope=Address("@rig"), owner_id=owner.id)
    )

    listed = await get_workspaces(
        engine=engine,
        actor=Actor(user=owner, unrestricted=False),
        user=owner,
        filter=WorkspaceFilter(),
    )

    assert private.id in {current.id for current in listed}

    await engine.database.dispose()


async def test_owner_publishes_a_private_workspace_with_manage_access() -> None:
    engine = await _build_engine()
    owner = await _create_user(engine, "owner")
    await _grant(engine, owner, "@rig", ComponentAccessLevel.MANAGE)

    private = await engine.workspaces.create(
        Workspace.Create(name="scratch", scope=Address("@rig"), owner_id=owner.id)
    )

    updated = await update_workspace(
        engine=engine,
        actor=Actor(user=owner, unrestricted=False),
        user=owner,
        id=private.id,
        update={"owner_id": None},
    )

    assert updated.owner_id is None

    await engine.database.dispose()


async def test_publishing_requires_manage_on_the_placement() -> None:
    engine = await _build_engine()
    owner = await _create_user(engine, "owner")
    await _grant(engine, owner, "@rig", ComponentAccessLevel.VIEW)

    private = await engine.workspaces.create(
        Workspace.Create(name="scratch", scope=Address("@rig"), owner_id=owner.id)
    )

    with pytest.raises(NotPermittedError):
        await update_workspace(
            engine=engine,
            actor=Actor(user=owner, unrestricted=False),
            user=owner,
            id=private.id,
            update={"owner_id": None},
        )

    await engine.database.dispose()


async def test_a_manager_takes_a_shared_workspace_private() -> None:
    engine = await _build_engine()
    manager = await _create_user(engine, "manager")
    await _grant(engine, manager, "@rig", ComponentAccessLevel.MANAGE)

    shared = await engine.workspaces.create(Workspace.Create(name="team", scope=Address("@rig")))

    updated = await update_workspace(
        engine=engine,
        actor=Actor(user=manager, unrestricted=False),
        user=manager,
        id=shared.id,
        update={"owner_id": manager.id},
    )

    assert updated.owner_id == manager.id

    await engine.database.dispose()


async def test_taking_a_workspace_private_requires_manage_on_the_placement() -> None:
    engine = await _build_engine()
    viewer = await _create_user(engine, "viewer")
    await _grant(engine, viewer, "@rig", ComponentAccessLevel.VIEW)

    shared = await engine.workspaces.create(Workspace.Create(name="team", scope=Address("@rig")))

    with pytest.raises(NotPermittedError):
        await update_workspace(
            engine=engine,
            actor=Actor(user=viewer, unrestricted=False),
            user=viewer,
            id=shared.id,
            update={"owner_id": viewer.id},
        )

    await engine.database.dispose()


async def test_a_workspace_cannot_be_given_to_somebody_else() -> None:
    engine = await _build_engine()
    manager = await _create_user(engine, "manager")
    other = await _create_user(engine, "other")
    await _grant(engine, manager, "@rig", ComponentAccessLevel.MANAGE)

    shared = await engine.workspaces.create(Workspace.Create(name="team", scope=Address("@rig")))

    with pytest.raises(NotPermittedError):
        await update_workspace(
            engine=engine,
            actor=Actor(user=manager, unrestricted=False),
            user=manager,
            id=shared.id,
            update={"owner_id": other.id},
        )

    await engine.database.dispose()


async def test_taking_a_workspace_private_clears_the_logged_out_and_dashboard_markers() -> None:
    engine = await _build_engine()
    manager = await _create_user(engine, "manager")
    await engine.database.user_permissions.create(
        UserPermission.Create(
            user_id=manager.id,
            target_type=PermissionTargetType.ALL,
            target="",
            level=ComponentAccessLevel.MANAGE,
        )
    )

    shared = await engine.workspaces.create(
        Workspace.Create(name="landing", show_when_logged_out=True, global_dashboard=True)
    )

    updated = await update_workspace(
        engine=engine,
        actor=Actor(user=manager, unrestricted=False),
        user=manager,
        id=shared.id,
        update={"owner_id": manager.id},
    )

    assert updated.owner_id == manager.id
    assert updated.show_when_logged_out is False
    assert updated.global_dashboard is False

    await engine.database.dispose()


async def test_owner_losing_view_access_loses_the_workspace() -> None:
    engine = await _build_engine(access="deny")
    owner = await _create_user(engine, "owner")

    private = await engine.workspaces.create(
        Workspace.Create(name="scratch", scope=Address("@rig"), owner_id=owner.id)
    )

    with pytest.raises(NotFoundError):
        await get_workspace(
            engine=engine,
            actor=Actor(user=owner, unrestricted=False),
            user=owner,
            id=private.id,
        )

    await engine.database.dispose()


async def test_owner_edits_their_private_workspace_without_manage_access() -> None:
    engine = await _build_engine()
    owner = await _create_user(engine, "owner")
    await _grant(engine, owner, "@rig", ComponentAccessLevel.VIEW)

    private = await engine.workspaces.create(
        Workspace.Create(name="scratch", scope=Address("@rig"), owner_id=owner.id)
    )

    updated = await update_workspace(
        engine=engine,
        actor=Actor(user=owner, unrestricted=False),
        user=owner,
        id=private.id,
        update={"name": "renamed"},
    )

    assert updated.name == "renamed"

    await engine.database.dispose()


async def test_owner_deletes_their_private_workspace() -> None:
    engine = await _build_engine()
    owner = await _create_user(engine, "owner")
    await _grant(engine, owner, "@rig", ComponentAccessLevel.VIEW)

    private = await engine.workspaces.create(
        Workspace.Create(name="scratch", scope=Address("@rig"), owner_id=owner.id)
    )

    await delete_workspace(
        engine=engine,
        actor=Actor(user=owner, unrestricted=False),
        user=owner,
        id=private.id,
    )

    assert await engine.workspaces.where(Workspace.id == private.id).first() is None

    await engine.database.dispose()


async def test_viewer_cannot_edit_a_shared_workspace() -> None:
    engine = await _build_engine()
    viewer = await _create_user(engine, "viewer")
    await _grant(engine, viewer, "@rig", ComponentAccessLevel.VIEW)

    shared = await engine.workspaces.create(Workspace.Create(name="team", scope=Address("@rig")))

    with pytest.raises(NotPermittedError):
        await update_workspace(
            engine=engine,
            actor=Actor(user=viewer, unrestricted=False),
            user=viewer,
            id=shared.id,
            update={"name": "renamed"},
        )

    await engine.database.dispose()


async def test_engine_placed_workspace_is_visible_to_any_authenticated_user() -> None:
    engine = await _build_engine()
    user = await _create_user(engine, "viewer")

    home = await engine.workspaces.create(Workspace.Create(name="home"))

    found = await get_workspace(
        engine=engine,
        actor=Actor(user=user, unrestricted=False),
        user=user,
        id=home.id,
    )

    assert found.id == home.id

    await engine.database.dispose()


async def test_creating_a_shared_engine_workspace_needs_an_all_target_grant() -> None:
    engine = await _build_engine()
    user = await _create_user(engine, "viewer")

    with pytest.raises(NotPermittedError):
        await create_workspace(
            engine=engine,
            actor=Actor(user=user, unrestricted=False),
            user=user,
            workspace=Workspace.Create(name="home"),
        )

    await engine.database.dispose()


async def test_all_target_manage_grant_creates_a_shared_engine_workspace() -> None:
    engine = await _build_engine()
    user = await _create_user(engine, "operator")
    await engine.database.user_permissions.create(
        UserPermission.Create(
            user_id=user.id,
            target_type=PermissionTargetType.ALL,
            target="",
            level=ComponentAccessLevel.MANAGE,
        )
    )

    created = await create_workspace(
        engine=engine,
        actor=Actor(user=user, unrestricted=False),
        user=user,
        workspace=Workspace.Create(name="home"),
    )

    assert created.scope == Address("@")
    assert created.owner_id is None

    await engine.database.dispose()


async def test_any_user_creates_a_private_engine_workspace() -> None:
    """A personal home tab needs only the view every authenticated user has on the engine."""
    engine = await _build_engine()
    user = await _create_user(engine, "viewer")

    created = await create_workspace(
        engine=engine,
        actor=Actor(user=user, unrestricted=False),
        user=user,
        workspace=Workspace.Create(name="mine", owner_id=user.id),
    )

    assert created.owner_id == user.id
    assert created.scope == Address("@")

    await engine.database.dispose()


async def test_owner_moves_a_private_workspace_with_view_on_both_ends() -> None:
    engine = await _build_engine()
    user = await _create_user(engine, "viewer")
    await _grant(engine, user, "@rig", ComponentAccessLevel.VIEW)

    private = await engine.workspaces.create(
        Workspace.Create(name="scratch", scope=Address("@rig"), owner_id=user.id)
    )

    moved = await update_workspace(
        engine=engine,
        actor=Actor(user=user, unrestricted=False),
        user=user,
        id=private.id,
        update={"scope": Address("@")},
    )

    assert moved.scope == Address("@")

    await engine.database.dispose()


async def test_moving_a_private_workspace_requires_view_on_the_destination() -> None:
    engine = await _build_engine(secret=True)
    user = await _create_user(engine, "viewer")
    await _grant(engine, user, "@rig", ComponentAccessLevel.VIEW)

    private = await engine.workspaces.create(
        Workspace.Create(name="scratch", scope=Address("@rig"), owner_id=user.id)
    )

    with pytest.raises(NotFoundError):
        await update_workspace(
            engine=engine,
            actor=Actor(user=user, unrestricted=False),
            user=user,
            id=private.id,
            update={"scope": Address("@secret")},
        )

    await engine.database.dispose()


async def test_moving_a_shared_workspace_requires_manage_on_the_destination() -> None:
    engine = await _build_engine()
    manager = await _create_user(engine, "manager")
    await _grant(engine, manager, "@rig", ComponentAccessLevel.MANAGE)

    shared = await engine.workspaces.create(Workspace.Create(name="rig", scope=Address("@rig")))

    with pytest.raises(NotPermittedError):
        await update_workspace(
            engine=engine,
            actor=Actor(user=manager, unrestricted=False),
            user=manager,
            id=shared.id,
            update={"scope": Address("@")},
        )

    await engine.database.dispose()


async def _engine_manager(engine: Engine) -> User:
    manager = await _create_user(engine, "manager")
    await engine.database.user_permissions.create(
        UserPermission.Create(
            user_id=manager.id,
            target_type=PermissionTargetType.ALL,
            target="",
            level=ComponentAccessLevel.MANAGE,
        )
    )
    return manager


async def test_moving_a_workspace_pins_its_relative_widget_addresses() -> None:
    engine = await _build_engine()
    manager = await _engine_manager(engine)
    widgets: list[dict[str, object]] = [
        {"id": "a", "type": "button", "buttons": [{"address": ""}, {"address": "@other"}]},
        {"id": "b", "type": "procedures", "procedureAddress": "arm"},
        {"id": "c", "type": "video", "query": "::queries::video"},
        {"id": "d", "type": "records", "filter": {"address": ":all"}},
        {"id": "e", "type": "meter", "particleAddress": None},
    ]
    data = {"layout": [{"widgets": widgets}]}
    shared = await engine.workspaces.create(
        Workspace.Create(name="rig", scope=Address("@rig"), data=data)
    )
    await engine.workspace_edits.create(
        WorkspaceEditCreate(user_id=manager.id, workspace_id=shared.id, data=data)
    )

    moved = await update_workspace(
        engine=engine,
        actor=Actor(user=manager, unrestricted=False),
        user=manager,
        id=shared.id,
        update={"scope": Address("@")},
    )

    edit = await engine.workspace_edits.get(manager.id, shared.id)
    assert edit is not None
    for pinned in (moved.data, edit.data):
        a, b, c, d, e = pinned["layout"][0]["widgets"]
        assert [button["address"] for button in a["buttons"]] == ["", "@other"]
        assert b["procedureAddress"] == "@rig.arm"
        assert c["query"] == "::queries::video"
        assert d["filter"]["address"] == "@rig:all"
        assert e["particleAddress"] is None

    await engine.database.dispose()


async def test_moving_a_workspace_off_the_engine_root_clears_the_logged_out_marker() -> None:
    engine = await _build_engine()
    manager = await _engine_manager(engine)
    landing = await engine.workspaces.create(
        Workspace.Create(name="landing", show_when_logged_out=True)
    )

    moved = await update_workspace(
        engine=engine,
        actor=Actor(user=manager, unrestricted=False),
        user=manager,
        id=landing.id,
        update={"scope": Address("@rig")},
    )

    assert moved.scope == Address("@rig")
    assert moved.show_when_logged_out is False

    await engine.database.dispose()


async def test_private_workspace_redacts_a_denied_widget() -> None:
    """Owning a workspace does not grant its owner access to what its widgets point at."""
    engine = await _build_engine(secret=True)
    owner = await _create_user(engine, "owner")
    await _grant(engine, owner, "@rig", ComponentAccessLevel.VIEW)
    private = await engine.workspaces.create(
        Workspace.Create(
            name="scratch", scope=Address("@rig"), owner_id=owner.id, data=_widget_layout()
        )
    )

    result = await get_workspace(
        engine=engine, actor=Actor(user=owner, unrestricted=False), user=owner, id=private.id
    )

    widget = result.data["layout"][0]["widgets"][0]
    assert widget["restricted"] is True
    assert "address" not in widget

    await engine.database.dispose()


async def test_update_private_workspace_preserves_config_behind_redacted_stub() -> None:
    """An owner writing back what they read must not destroy configuration they cannot see."""
    engine = await _build_engine(secret=True)
    owner = await _create_user(engine, "owner")
    await _grant(engine, owner, "@rig", ComponentAccessLevel.VIEW)
    private = await engine.workspaces.create(
        Workspace.Create(
            name="scratch",
            scope=Address("@rig"),
            owner_id=owner.id,
            data=_widget_layout(arguments={"depth": 1}),
        )
    )

    fetched = await get_workspace(
        engine=engine, actor=Actor(user=owner, unrestricted=False), user=owner, id=private.id
    )
    assert fetched.data["layout"][0]["widgets"][0]["restricted"] is True

    await update_workspace(
        engine=engine,
        actor=Actor(user=owner, unrestricted=False),
        user=owner,
        id=private.id,
        update={"data": fetched.data},
    )

    stored = await engine.workspaces.where(Workspace.id == private.id).first()
    assert stored is not None
    widget = stored.data["layout"][0]["widgets"][0]
    assert widget["address"] == "@secret"
    assert widget["action"] == "peek"
    assert widget["arguments"] == {"depth": 1}

    await engine.database.dispose()


async def test_setting_the_logged_out_marker_requires_engine_manage() -> None:
    """Writing a workspace is not enough to change what an anonymous visitor sees."""
    engine = await _build_engine()
    manager = await _create_user(engine, "manager")
    await _grant(engine, manager, "@rig", ComponentAccessLevel.MANAGE)
    shared = await engine.workspaces.create(Workspace.Create(name="dash", scope=Address("@rig")))

    with pytest.raises(NotPermittedError):
        await update_workspace(
            engine=engine,
            actor=Actor(user=manager, unrestricted=False),
            user=manager,
            id=shared.id,
            update={"show_when_logged_out": True},
        )

    await engine.database.dispose()


async def test_creating_a_logged_out_workspace_requires_engine_manage() -> None:
    engine = await _build_engine()
    owner = await _create_user(engine, "owner")
    await _grant(engine, owner, "@rig", ComponentAccessLevel.VIEW)

    with pytest.raises(NotPermittedError):
        await create_workspace(
            engine=engine,
            actor=Actor(user=owner, unrestricted=False),
            user=owner,
            workspace=Workspace.Create(
                name="scratch",
                scope=Address("@rig"),
                owner_id=owner.id,
                show_when_logged_out=True,
            ),
        )

    await engine.database.dispose()


async def test_engine_manager_sets_the_logged_out_marker() -> None:
    """An all-target manage grant is what confers the right, without the user being an admin."""
    engine = await _build_engine()
    operator = await _create_user(engine, "operator")
    await engine.database.user_permissions.create(
        UserPermission.Create(
            user_id=operator.id,
            target_type=PermissionTargetType.ALL,
            target="",
            level=ComponentAccessLevel.MANAGE,
        )
    )
    shared = await engine.workspaces.create(Workspace.Create(name="home", scope=Address("@")))

    updated = await update_workspace(
        engine=engine,
        actor=Actor(user=operator, unrestricted=False),
        user=operator,
        id=shared.id,
        update={"show_when_logged_out": True},
    )

    assert updated.show_when_logged_out is True

    await engine.database.dispose()


async def test_setting_a_global_dashboard_requires_engine_manage() -> None:
    """Managing one component's workspace is not enough to put it on everyone's Home."""
    engine = await _build_engine()
    manager = await _create_user(engine, "manager")
    await _grant(engine, manager, "@rig", ComponentAccessLevel.MANAGE)
    shared = await engine.workspaces.create(Workspace.Create(name="dash", scope=Address("@rig")))

    with pytest.raises(NotPermittedError):
        await update_workspace(
            engine=engine,
            actor=Actor(user=manager, unrestricted=False),
            user=manager,
            id=shared.id,
            update={"global_dashboard": True},
        )

    with pytest.raises(NotPermittedError):
        await create_workspace(
            engine=engine,
            actor=Actor(user=manager, unrestricted=False),
            user=manager,
            workspace=Workspace.Create(name="other", scope=Address("@rig"), global_dashboard=True),
        )

    await engine.database.dispose()


async def test_engine_manager_sets_a_global_dashboard() -> None:
    engine = await _build_engine()
    manager = await _engine_manager(engine)
    shared = await engine.workspaces.create(Workspace.Create(name="dash", scope=Address("@rig")))

    updated = await update_workspace(
        engine=engine,
        actor=Actor(user=manager, unrestricted=False),
        user=manager,
        id=shared.id,
        update={"global_dashboard": True},
    )

    assert updated.global_dashboard is True

    await engine.database.dispose()
