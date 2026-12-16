"""User invite operations.

An administrator creates an invited user with a random password nobody knows, and the invite's
token is the one way to set a real one.
"""

import secrets
from datetime import datetime
from typing import TYPE_CHECKING

from ceres.__internal__.mail import deliver
from ceres.data import DataObject, EmailAddress, Username
from ceres.user import User

if TYPE_CHECKING:
    from uuid import UUID

    from ceres.engine import Engine


class InviteUserRequest(DataObject):
    """The account an administrator invites someone to."""

    username: Username
    """The invited user's username, which they can change after accepting."""

    email: EmailAddress
    """The invited user's email address."""

    admin: bool = False
    """Whether the invited user administers the engine."""


class IssuedUserInvite(DataObject):
    """An invite's token, shown once, beside the user it belongs to."""

    user: User
    """The invited user."""

    token: str
    """The token the invite's link carries."""

    expires: datetime
    """When the invite stops being accepted."""

    mailed: bool
    """Whether the link went out by mail, which needs `email` configured and the user's address."""


async def invite_user(
    engine: Engine, request: InviteUserRequest, inviter_id: UUID | None
) -> IssuedUserInvite:
    """Create an invited user and issue their invite."""
    user = await engine.users.create(
        User.Create(
            username=request.username,
            email=request.email,
            password=secrets.token_urlsafe(32),
            admin=request.admin,
        )
    )
    return await invite_again(engine, user, inviter_id)


async def invite_again(engine: Engine, user: User, inviter_id: UUID | None) -> IssuedUserInvite:
    """Replace a user's invite with a new one, mailing its link when the engine sends mail."""
    token = await engine.user_invites.issue(user.id, inviter_id=inviter_id)
    invite = await engine.user_invites.get(user.id)
    if invite is None:
        raise RuntimeError("An issued invite is stored.")

    mail = engine.mail
    mailed = await deliver(
        engine, None if mail is None else mail.send_invite(user, token, invite.expires)
    )
    return IssuedUserInvite(user=user, token=token, expires=invite.expires, mailed=mailed)
