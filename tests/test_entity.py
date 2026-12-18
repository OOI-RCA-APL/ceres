import pytest

from ceres.alert import Alert
from ceres.entity import EntityType
from ceres.group import Group, GroupMembership
from ceres.logs import LogEntry
from ceres.message import Message
from ceres.particle import Particle
from ceres.permission import GroupPermission, UserPermission
from ceres.user import User
from ceres.user_invite import UserInvite
from ceres.user_password_reset import UserPasswordReset
from ceres.user_variable import UserVariable
from ceres.variable import Variable
from ceres.workspace import Workspace, WorkspaceEdit


def test_entity_type_member_count():
    assert len(EntityType) == 15


def test_entity_type_string_values():
    assert EntityType.MESSAGE == "message"
    assert EntityType.PARTICLE == "particle"
    assert EntityType.ALERT == "alert"
    assert EntityType.LOG_ENTRY == "log-entry"
    assert EntityType.USER == "user"
    assert EntityType.VARIABLE == "variable"
    assert EntityType.USER_VARIABLE == "user-variable"
    assert EntityType.USER_INVITE == "user-invite"
    assert EntityType.USER_PASSWORD_RESET == "user-password-reset"
    assert EntityType.WORKSPACE == "workspace"
    assert EntityType.WORKSPACE_EDIT == "workspace-edit"
    assert EntityType.GROUP == "group"
    assert EntityType.GROUP_MEMBERSHIP == "group-membership"
    assert EntityType.USER_PERMISSION == "user-permission"
    assert EntityType.GROUP_PERMISSION == "group-permission"


EXPECTED_CLASSES: dict[EntityType, type] = {
    EntityType.MESSAGE: Message,
    EntityType.PARTICLE: Particle,
    EntityType.ALERT: Alert,
    EntityType.LOG_ENTRY: LogEntry,
    EntityType.USER: User,
    EntityType.VARIABLE: Variable,
    EntityType.USER_VARIABLE: UserVariable,
    EntityType.USER_INVITE: UserInvite,
    EntityType.USER_PASSWORD_RESET: UserPasswordReset,
    EntityType.WORKSPACE: Workspace,
    EntityType.WORKSPACE_EDIT: WorkspaceEdit,
    EntityType.GROUP: Group,
    EntityType.GROUP_MEMBERSHIP: GroupMembership,
    EntityType.USER_PERMISSION: UserPermission,
    EntityType.GROUP_PERMISSION: GroupPermission,
}


@pytest.mark.parametrize("entity_type", EntityType)
def test_cls_returns_correct_class(entity_type: EntityType):
    assert entity_type.cls is EXPECTED_CLASSES[entity_type]


@pytest.mark.parametrize("entity_type", EntityType)
def test_from_class_round_trips_with_cls(entity_type: EntityType):
    assert EntityType.from_class(entity_type.cls) is entity_type


def test_from_class_raises_for_unknown_class():
    with pytest.raises(ValueError, match="Unknown entity type"):
        EntityType.from_class(int)  # type: ignore[arg-type]


EXPECTED_ALIASES: dict[str, EntityType] = {
    "messages": EntityType.MESSAGE,
    "particles": EntityType.PARTICLE,
    "alerts": EntityType.ALERT,
    "log-entries": EntityType.LOG_ENTRY,
    "logs": EntityType.LOG_ENTRY,
    "users": EntityType.USER,
    "variables": EntityType.VARIABLE,
    "user-variables": EntityType.USER_VARIABLE,
    "user-invites": EntityType.USER_INVITE,
    "user-password-resets": EntityType.USER_PASSWORD_RESET,
    "workspaces": EntityType.WORKSPACE,
    "workspace-edits": EntityType.WORKSPACE_EDIT,
    "groups": EntityType.GROUP,
    "group-memberships": EntityType.GROUP_MEMBERSHIP,
    "user-permissions": EntityType.USER_PERMISSION,
    "group-permissions": EntityType.GROUP_PERMISSION,
}


@pytest.mark.parametrize("alias,expected", EXPECTED_ALIASES.items())
def test_alias_resolves_to_correct_member(alias: str, expected: EntityType):
    assert EntityType(alias) is expected


def test_passthrough_existing_member():
    assert EntityType(EntityType.MESSAGE) is EntityType.MESSAGE
