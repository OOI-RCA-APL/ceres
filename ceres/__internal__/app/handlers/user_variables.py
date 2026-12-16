from typing import TYPE_CHECKING

from ceres.data import DataObject, JSONSerializable
from ceres.error import NotFoundError, UserVariableChangedError
from ceres.user_variable import UserVariable

if TYPE_CHECKING:
    from uuid import UUID

    from ceres.engine import Engine


class UserVariableData(DataObject):
    """One user variable as the API reports it, with the revision a write names to replace it."""

    name: str
    value: JSONSerializable
    revision: int


class AssignUserVariableData(DataObject):
    """Request body writing a user variable."""

    value: JSONSerializable
    revision: int | None = None
    """The revision the writer read, `None` when it expects the variable not to exist yet."""


class AssignedUserVariableData(DataObject):
    """Reply to a user variable write."""

    revision: int
    """The variable's revision after the write."""


async def list_user_variables(engine: Engine, user_id: UUID, prefix: str) -> list[UserVariableData]:
    """Return a user's variables whose names start with `prefix`, every one when it is empty."""
    stored = await engine.user_variables.revisions(user_id, prefix, prefix=True)
    return [
        UserVariableData(name=variable.name, value=variable.value, revision=variable.revision)
        for variable in stored
    ]


async def get_user_variable(engine: Engine, user_id: UUID, name: str) -> UserVariableData:
    """Return one user variable with its revision.

    Raises:
        NotFoundError: If the user has no variable by that name.
    """
    found = await engine.user_variables.revisions(user_id, name)
    if not found:
        raise NotFoundError()

    return UserVariableData(name=found[0].name, value=found[0].value, revision=found[0].revision)


async def assign_user_variable(
    engine: Engine, user_id: UUID, name: str, values: AssignUserVariableData
) -> AssignedUserVariableData:
    """Write a user variable if it is still at the revision the caller read.

    Raises:
        UserVariableChangedError: If another write replaced the revision the caller read.
    """
    outcome = await engine.user_variables.assign(
        user_id, name, values.value, revision=values.revision
    )
    if not outcome.written or outcome.revision is None:
        raise UserVariableChangedError(revision=outcome.revision)

    return AssignedUserVariableData(revision=outcome.revision)


async def delete_user_variable(engine: Engine, user_id: UUID, name: str) -> None:
    """Delete a user variable.

    Raises:
        NotFoundError: If the user has no variable by that name.
    """
    deleted = await engine.user_variables.where(
        UserVariable.user_id == user_id, UserVariable.name == name
    ).delete()
    if deleted == 0:
        raise NotFoundError()
