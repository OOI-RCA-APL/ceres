from datetime import timedelta
from typing import TYPE_CHECKING, ClassVar, override

from ceres.__internal__.entity import (
    BaseEntityManager,
    BaseEntityQuery,
    ConcreteEntity,
    EntityNaming,
    EntityQuery,
)
from ceres.__internal__.link_tokens import link_token_hash, new_link_token
from ceres.__internal__.models.user_password_resets import (
    UserPasswordResetCreate,
    UserPasswordResetField,
    UserPasswordResetFilter,
    UserPasswordResetOrder,
    UserPasswordResetUpdate,
    UserPasswordResetWhere,
)
from ceres.timing import utc
from ceres.user import User

if TYPE_CHECKING:
    from uuid import UUID

    from ceres.__internal__.protocols import DatabaseSource
    from ceres.condition import ConditionInput
    from ceres.data import Password

__all__ = [
    "UserPasswordReset",
    "UserPasswordResetManager",
    "USER_PASSWORD_RESET_LIFETIME",
]

USER_PASSWORD_RESET_LIFETIME = timedelta(hours=1)
"""How long an issued password reset can be used."""


class _BaseUserPasswordResetQuery(
    BaseEntityQuery[
        "UserPasswordReset",
        UserPasswordResetFilter,
        UserPasswordResetUpdate,
        "UserPasswordResetQuery",
    ]
):
    __slots__ = ()

    @override
    def where(  # type: ignore
        self,
        *conditions: ConditionInput[UserPasswordReset, UserPasswordResetWhere]
        | UserPasswordResetFilter,
    ) -> UserPasswordResetQuery:
        return super().where(*conditions)

    @override
    def _get_query_class(self) -> type[UserPasswordResetQuery]:
        return UserPasswordResetQuery


class UserPasswordResetQuery(
    EntityQuery[
        "UserPasswordReset",
        UserPasswordResetFilter,
        UserPasswordResetUpdate,
    ],
    _BaseUserPasswordResetQuery,
):
    """Query builder for `UserPasswordReset` records."""

    __slots__ = ()


class UserPasswordResetManager(
    BaseEntityManager[
        "UserPasswordReset",
        UserPasswordResetCreate,
        UserPasswordResetUpdate,
        UserPasswordResetFilter,
    ],
    _BaseUserPasswordResetQuery,
):
    """Database-bound manager for `UserPasswordReset` records."""

    __slots__ = ()

    def __init__(self, source: DatabaseSource, /) -> None:
        super().__init__(source, UserPasswordReset)

    async def get(self, user_id: UUID, /) -> UserPasswordReset | None:
        """Fetch a user's password reset.

        Args:
            user_id: Identifier of the user.

        Returns:
            The user's reset, or `None` if they hold none.
        """
        return await self.where(UserPasswordReset.user_id == user_id).first()

    async def issue(self, user_id: UUID, /, *, requester_id: UUID | None = None) -> str:
        """Give a user a new password reset, replacing any they hold.

        Args:
            user_id: Identifier of the user whose password is reset.
            requester_id: Identifier of the administrator issuing the reset, `None` when the
                user asked for it.

        Returns:
            The reset's token. Only its hash is stored so this is the one chance to read it.
        """
        token = new_link_token()
        created = utc()
        await self.create(
            UserPasswordReset.Create(
                user_id=user_id,
                token=link_token_hash(token),
                expires=created + USER_PASSWORD_RESET_LIFETIME,
                created=created,
                requester_id=requester_id,
            ),
            upsert=True,
        )
        return token

    async def find(self, token: str, /) -> UserPasswordReset | None:
        """Look up the unexpired password reset a token belongs to.

        Args:
            token: The token from a reset's link.

        Returns:
            The reset, or `None` when the token is unknown, used or expired.
        """
        return await self.where(
            UserPasswordReset.token == link_token_hash(token),
            UserPasswordReset.expires > utc(),
        ).first()

    async def accept(self, token: str, password: Password, /) -> User | None:
        """Set the user's new password and use up the reset.

        Deleting the reset is the step that claims it so of two uses racing on one token only
        the first sets a password.

        Args:
            token: The token from a reset's link.
            password: The new password.

        Returns:
            The user, or `None` when the token is unknown, used or expired, or the user is
            disabled.
        """
        reset = await self.find(token)
        if reset is None:
            return None

        users = self._get_database().users
        user = await users.get(reset.user_id)
        if user is None or user.disabled:
            return None

        password = await users._maybe_hash_password(password)
        claimed = await self.where(
            UserPasswordReset.user_id == reset.user_id,
            UserPasswordReset.token == reset.token,
        ).delete()
        if claimed != 1:
            return None

        await users.where(User.id == user.id).update({"password": password})
        return await users.get(user.id)


class UserPasswordReset(UserPasswordResetCreate, ConcreteEntity, slots=True):
    """A single-use link that lets a user set a new password in place of a forgotten one.

    The user asks for it from the login page, or an administrator issues it. The reset stores
    only the SHA-256 of its token, and using it or deleting the user removes it.
    """

    Manager = UserPasswordResetManager
    Create = UserPasswordResetCreate
    Update = UserPasswordResetUpdate
    Filter = UserPasswordResetFilter
    Where = UserPasswordResetWhere
    Field = UserPasswordResetField
    Order = UserPasswordResetOrder

    __entity_naming__: ClassVar[EntityNaming] = EntityNaming("user_password_reset")
