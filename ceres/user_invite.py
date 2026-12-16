import hashlib
import secrets
from datetime import timedelta
from typing import TYPE_CHECKING, ClassVar, override

from ceres.__internal__.entity import (
    BaseEntityManager,
    BaseEntityQuery,
    ConcreteEntity,
    EntityNaming,
    EntityQuery,
)
from ceres.__internal__.models.user_invites import (
    UserInviteCreate,
    UserInviteField,
    UserInviteFilter,
    UserInviteOrder,
    UserInviteUpdate,
    UserInviteWhere,
)
from ceres.timing import utc
from ceres.user import User

if TYPE_CHECKING:
    from uuid import UUID

    from ceres.__internal__.protocols import DatabaseSource
    from ceres.condition import ConditionInput
    from ceres.data import Password

__all__ = [
    "UserInvite",
    "UserInviteManager",
    "USER_INVITE_LIFETIME",
]

USER_INVITE_LIFETIME = timedelta(days=7)
"""How long an issued invite can be accepted."""


def _token_hash(token: str) -> str:
    return hashlib.sha256(token.encode()).hexdigest()


class _BaseUserInviteQuery(
    BaseEntityQuery[
        "UserInvite",
        UserInviteFilter,
        UserInviteUpdate,
        "UserInviteQuery",
    ]
):
    __slots__ = ()

    @override
    def where(  # type: ignore
        self,
        *conditions: ConditionInput[UserInvite, UserInviteWhere] | UserInviteFilter,
    ) -> UserInviteQuery:
        return super().where(*conditions)

    @override
    def _get_query_class(self) -> type[UserInviteQuery]:
        return UserInviteQuery


class UserInviteQuery(
    EntityQuery[
        "UserInvite",
        UserInviteFilter,
        UserInviteUpdate,
    ],
    _BaseUserInviteQuery,
):
    """Query builder for `UserInvite` records."""

    __slots__ = ()


class UserInviteManager(
    BaseEntityManager[
        "UserInvite",
        UserInviteCreate,
        UserInviteUpdate,
        UserInviteFilter,
    ],
    _BaseUserInviteQuery,
):
    """Database-bound manager for `UserInvite` records."""

    __slots__ = ()

    def __init__(self, source: DatabaseSource, /) -> None:
        super().__init__(source, UserInvite)

    async def get(self, user_id: UUID, /) -> UserInvite | None:
        """Fetch a user's invite.

        Args:
            user_id: Identifier of the invited user.

        Returns:
            The user's invite, or `None` if they hold none.
        """
        return await self.where(UserInvite.user_id == user_id).first()

    async def issue(self, user_id: UUID, /, *, inviter_id: UUID | None = None) -> str:
        """Give a user a new invite, replacing any they hold.

        Args:
            user_id: Identifier of the user to invite.
            inviter_id: Identifier of the administrator issuing the invite.

        Returns:
            The invite's token. Only its hash is stored, so this is the one chance to read it.
        """
        token = secrets.token_urlsafe(32)
        created = utc()
        await self.create(
            UserInvite.Create(
                user_id=user_id,
                token=_token_hash(token),
                expires=created + USER_INVITE_LIFETIME,
                created=created,
                inviter_id=inviter_id,
            ),
            upsert=True,
        )
        return token

    async def find(self, token: str, /) -> UserInvite | None:
        """Look up the unexpired invite a token belongs to.

        Args:
            token: The token from an invite's link.

        Returns:
            The invite, or `None` when the token is unknown, used or expired.
        """
        return await self.where(
            UserInvite.token == _token_hash(token), UserInvite.expires > utc()
        ).first()

    async def accept(self, token: str, password: Password, /) -> User | None:
        """Set the invited user's password and use up the invite.

        Deleting the invite is the step that claims it, so of two acceptances racing on one
        token only the first sets a password.

        Args:
            token: The token from an invite's link.
            password: The password the invited user chose.

        Returns:
            The user, or `None` when the token is unknown, used or expired, or the user is
            disabled.
        """
        invite = await self.find(token)
        if invite is None:
            return None

        users = self._get_database().users
        user = await users.get(invite.user_id)
        if user is None or user.disabled:
            return None

        password = await users._maybe_hash_password(password)
        claimed = await self.where(
            UserInvite.user_id == invite.user_id, UserInvite.token == invite.token
        ).delete()
        if claimed != 1:
            return None

        await users.where(User.id == user.id).update({"password": password})
        return await users.get(user.id)


class UserInvite(UserInviteCreate, ConcreteEntity, slots=True):
    """A single-use link that lets a user an administrator created set their own password.

    The invited user holds a random password nobody knows until they accept, so they cannot
    sign in before then. The invite stores only the SHA-256 of its token, and accepting it or
    deleting the user removes it.
    """

    Manager = UserInviteManager
    Create = UserInviteCreate
    Update = UserInviteUpdate
    Filter = UserInviteFilter
    Where = UserInviteWhere
    Field = UserInviteField
    Order = UserInviteOrder

    __entity_naming__: ClassVar[EntityNaming] = EntityNaming("user_invite")
