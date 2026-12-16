"""Account mail the engine sends: invites and password resets."""

from collections.abc import Coroutine
from typing import TYPE_CHECKING, Any
from urllib.parse import urlencode

from ceres.__internal__.core import Mailer

if TYPE_CHECKING:
    from datetime import datetime

    from ceres.config import EmailConfig
    from ceres.engine import Engine
    from ceres.user import User


async def deliver(engine: Engine, sending: Coroutine[Any, Any, None] | None) -> bool:
    """Send one account mail, answering whether it went out.

    A refused mail is logged rather than raised because every caller still has the link to
    show or to try again with.

    Args:
        engine: The engine whose log records a refusal.
        sending: The mail being sent, `None` when the engine sends no mail.

    Returns:
        Whether the mail server took the mail.
    """
    if sending is None:
        return False

    try:
        await sending
    except (ConnectionError, ValueError) as error:
        engine.log.warning(f"Failed to send mail. {error}")
        return False

    return True


class EngineMail:
    """The engine's account mail, sent through the configured mail server.

    Every link points at `console.url` because a request's own `Host` header can be forged and
    would send a link carrying a token to someone else's site.
    """

    def __init__(self, email: EmailConfig, console_url: str, project: str) -> None:
        self._mailer = Mailer(email)
        self._console_url = console_url
        self._project = project

    async def send(self, recipient: str, subject: str, body: str) -> None:
        """Send one plain text mail.

        Raises:
            ValueError: If `recipient` is no mail address.
            ConnectionError: If the mail server refuses the mail.
        """
        await self._mailer.send(recipient, subject, body)

    async def send_invite(self, user: User, token: str, expires: datetime) -> None:
        """Mail a user the link that accepts their invite."""
        link = self._link(invite=token)
        await self.send(
            user.email,
            f"Your account on {self._project}",
            f"You are invited to {self._project} as {user.username}.\n\n"
            f"Set your password here to sign in:\n{link}\n\n"
            f"The link works once, until {_written(expires)}.\n",
        )

    async def send_password_reset(self, user: User, token: str, expires: datetime) -> None:
        """Mail a user the link that sets a new password in place of a forgotten one."""
        link = self._link(reset=token)
        await self.send(
            user.email,
            f"Reset your password on {self._project}",
            f"Someone asked to reset the password of {user.username} on {self._project}.\n\n"
            f"Set a new password here:\n{link}\n\n"
            f"The link works once, until {_written(expires)}. If you did not ask for it, ignore "
            "this mail and your password stays as it is.\n",
        )

    def _link(self, **query: str) -> str:
        return f"{self._console_url}/login?{urlencode(query)}"


def _written(moment: datetime) -> str:
    return moment.strftime("%Y-%m-%d %H:%M UTC")
