"""Password reset operations.

An administrator issues a reset for a user who cannot sign in, and anyone can ask for one by
mail from the login page.
"""

from datetime import datetime
from time import monotonic
from typing import TYPE_CHECKING

from ceres.__internal__.core import normalize_email
from ceres.__internal__.mail import deliver
from ceres.data import DataObject
from ceres.user import User

if TYPE_CHECKING:
    from uuid import UUID

    from ceres.engine import Engine

REQUEST_INTERVAL = 300.0
"""Seconds before a user's asking from the login page mails them again, which keeps anyone who
knows their username from filling their inbox."""


class IssuedUserPasswordReset(DataObject):
    """A password reset's token, shown once, beside the user it belongs to."""

    user: User
    """The user whose password the reset sets."""

    token: str
    """The token the reset's link carries."""

    expires: datetime
    """When the reset stops working."""

    mailed: bool
    """Whether the link went out by mail, which needs `email` configured and the user's address."""


async def reset_password(
    engine: Engine, user: User, requester_id: UUID | None
) -> IssuedUserPasswordReset:
    """Give a user a new password reset, mailing its link when the engine sends mail."""
    token = await engine.user_password_resets.issue(user.id, requester_id=requester_id)
    reset = await engine.user_password_resets.get(user.id)
    if reset is None:
        raise RuntimeError("An issued password reset is stored.")

    mail = engine.mail
    mailed = await deliver(
        engine, None if mail is None else mail.send_password_reset(user, token, reset.expires)
    )
    return IssuedUserPasswordReset(user=user, token=token, expires=reset.expires, mailed=mailed)


class PasswordResetRequests:
    """Mails a password reset to whoever a login page request names, at most once a while.

    The times live in memory, so a restart lets a user ask again at once.
    """

    def __init__(self) -> None:
        self._last: dict[UUID, float] = {}

    async def request(self, engine: Engine, login: str) -> None:
        """Mail a reset to the user whose username or email address is `login`.

        Does nothing for an unknown, disabled or invited user, one without an address or one
        mailed in the last `REQUEST_INTERVAL` seconds, and never tells the caller which.
        """
        mail = engine.mail
        if mail is None:
            return

        # A username holds no `@`, and a malformed address names nobody.
        if "@" in login:
            email = normalize_email(login)
            if email is None:
                return

            condition = User.email == email
        else:
            condition = User.username == login

        user = await engine.users.where(condition).first()
        if user is None or user.disabled or not user.email:
            return

        if await engine.user_invites.get(user.id) is not None:
            return

        now = monotonic()
        self._last = {
            id: moment for id, moment in self._last.items() if now - moment < REQUEST_INTERVAL
        }
        if user.id in self._last:
            return

        self._last[user.id] = now
        await reset_password(engine, user, None)
