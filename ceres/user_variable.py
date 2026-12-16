from typing import TYPE_CHECKING, Annotated, ClassVar, Unpack, override

from pydantic import StringConstraints

from ceres.__internal__.core import StoredUserVariable, UserVariableWrite
from ceres.__internal__.database.errors import wrap_database_errors
from ceres.__internal__.entity import (
    BaseEntityManager,
    BaseEntityQuery,
    ConcreteEntity,
    EntityNaming,
    EntityQuery,
)
from ceres.__internal__.manager import BaseNodeManager
from ceres.__internal__.models.user_variables import (
    UserVariableCreate,
    UserVariableField,
    UserVariableFilter,
    UserVariableFilterArgs,
    UserVariableOrder,
    UserVariableUpdate,
)

if TYPE_CHECKING:
    from uuid import UUID

    from ceres.__internal__.protocols import DatabaseSource, NodeSource
    from ceres.condition import ConditionInput
    from ceres.data import JSONSerializable

__all__ = [
    "UserVariable",
    "UserVariableName",
    "UserVariableField",
    "UserVariableOrder",
    "UserVariableFilterArgs",
    "UserVariableFilter",
    "UserVariableCreate",
    "UserVariableUpdate",
    "UserVariableManager",
    "BoundUserVariableManager",
    "StoredUserVariable",
    "UserVariableWrite",
]

type UserVariableName = Annotated[str, StringConstraints(pattern=r"^[^/]+(/[^/]+)*$")]
"""A user variable's name, non-empty segments separated by `/`, such as
`console/workspaces/pinned`."""


class _BaseUserVariableQuery(
    BaseEntityQuery[
        "UserVariable",
        UserVariableFilter,
        UserVariableUpdate,
        "UserVariableQuery",
    ]
):
    __slots__ = ()

    @override
    def _get_query_class(self) -> type[UserVariableQuery]:
        return UserVariableQuery

    @override
    def where(  # type: ignore
        self,
        *conditions: ConditionInput[UserVariable] | UserVariableFilter,
        **kwargs: Unpack[UserVariableFilterArgs],
    ) -> UserVariableQuery:
        return super().where(*conditions, **kwargs)


class UserVariableQuery(
    EntityQuery[
        "UserVariable",
        UserVariableFilter,
        UserVariableUpdate,
    ],
    _BaseUserVariableQuery,
):
    """Query builder for `UserVariable` records."""

    __slots__ = ()


class UserVariableManager(
    BaseEntityManager[
        "UserVariable",
        UserVariableCreate,
        UserVariableUpdate,
        UserVariableFilter,
        UserVariableFilterArgs,
    ],
    _BaseUserVariableQuery,
):
    """Database-bound manager for `UserVariable` records."""

    __slots__ = ()

    def __init__(self, source: DatabaseSource, /) -> None:
        super().__init__(source, UserVariable)

    async def get(self, user_id: UUID, name: str, /) -> UserVariable | None:
        """Fetch a single user variable by its composite key.

        Args:
            user_id: Identifier of the user that owns the variable.
            name: Name of the variable.

        Returns:
            The matching variable, or `None` if the user has no variable by that name.
        """
        return await self.where(UserVariable.user_id == user_id, UserVariable.name == name).first()

    async def revisions(
        self, user_id: UUID, name: str, /, *, prefix: bool = False
    ) -> list[StoredUserVariable]:
        """Read a user's variables with the revisions a later `assign` compares against.

        Args:
            user_id: Identifier of the user that owns the variables.
            name: The variable's name, or with `prefix` the leading text of every name to read,
                such as `console/workspaces/`.
            prefix: Read every variable whose name starts with `name`.

        Returns:
            The variables found, in name order.
        """
        database = self.__database__
        await database.ready()
        with wrap_database_errors():
            return await database._store().user_variables(user_id, name, prefix)

    async def assign(
        self,
        user_id: UUID,
        name: str,
        value: JSONSerializable,
        /,
        revision: int | None,
    ) -> UserVariableWrite:
        """Write a user variable only if nobody wrote it since it was read.

        The check and the write are one statement, so of two writers starting from the same
        revision only one succeeds, and the other learns the revision that beat it.

        Args:
            user_id: Identifier of the user that owns the variable.
            name: Name of the variable.
            value: The value to store.
            revision: The revision the writer read, or `None` when it expects the variable not
                to exist yet.

        Returns:
            Whether the write landed, with the variable's revision now.
        """
        database = self.__database__
        await database.ready()
        with wrap_database_errors():
            return await database._store().assign_user_variable(user_id, name, value, revision)


class BoundUserVariableManager(UserVariableManager, BaseNodeManager):
    """Component-bound user variable manager exposed to nodes."""

    __slots__ = ()

    def __init__(self, source: NodeSource, /) -> None:
        super().__init__(source)


class UserVariable(UserVariableCreate, ConcreteEntity, slots=True):
    """A named value one user owns, such as the console's open workspaces for that user.

    User variables are keyed by `(user_id, name)` and store arbitrary JSON-serializable values.
    Names are namespaced with `/`, such as `console/workspaces/pinned`. Every write moves the
    variable's revision, which `UserVariableManager.assign` compares to keep concurrent writers
    from overwriting each other.
    """

    Manager = UserVariableManager
    BoundManager = BoundUserVariableManager
    Create = UserVariableCreate
    Update = UserVariableUpdate
    Filter = UserVariableFilter
    FilterArgs = UserVariableFilterArgs
    Field = UserVariableField
    Order = UserVariableOrder

    __entity_naming__: ClassVar[EntityNaming] = EntityNaming("user_variable")
