"""The engine as the native server's host.

The native server owns HTTP and answers most requests by calling one named operation
here. Each operation validates its own arguments through Pydantic and runs the engine
and query-layer code itself so filters, permissions, and wire shapes keep their exact
behavior whatever the transport.

Results cross the boundary as one JSON envelope per call, `{"ok": ...}` for a payload,
`{"error": {"status", "envelope"}}` for a typed refusal, `{"response": ...}` for a
media output the server serves as a body of its own, which it serves verbatim, and
`{"live": ...}` for the live source a WebRTC session plays. Streams
open under a handle and yield one pre-serialized message at a time.
"""

from __future__ import annotations

import asyncio
import json
from collections.abc import AsyncIterator, Callable
from contextlib import AsyncExitStack
from dataclasses import asdict, dataclass
from itertools import count
from typing import TYPE_CHECKING, Any

from pydantic import ValidationError

from ceres.__internal__.app.handlers.user_password_resets import PasswordResetRequests
from ceres.data import Password, to_json, validate
from ceres.error import (
    Error,
    HTTPError,
    NotAuthenticatedError,
    NotFoundError,
    ProcedureInternalError,
    ValidationFailedError,
    ValidationProblem,
    trace,
)
from ceres.user import User

if TYPE_CHECKING:
    from collections.abc import Awaitable, Mapping
    from uuid import UUID

    from ceres.__internal__.live import LiveOutput
    from ceres.component import BaseOutput, FileOutput, StreamingOutput
    from ceres.engine import Engine

_OPERATIONS: dict[str, Callable[[Host, dict[str, Any]], Any]] = {}
"""Every named operation, resolved once at import."""

_STREAMS: dict[str, Callable[[Host, dict[str, Any]], AsyncIterator[str]]] = {}
"""Every named stream, each an async iterator of serialized messages."""


@dataclass(frozen=True, slots=True)
class Served:
    """A response the server produces itself, described for it to serve.

    An operation returns one of these instead of a payload, and it travels in its
    own envelope rather than inside the payload so a procedure returning data that
    happens to look like a description cannot pass itself off as one.
    """

    description: dict[str, Any]
    """The status, headers, body source, and the handle to release once the body ends."""


@dataclass(frozen=True, slots=True)
class Live:
    """The live source a procedure's output reads, for the server to play over WebRTC.

    It travels in its own envelope for the same reason a `Served` description does.
    """

    source: dict[str, Any]
    """The source's URL, transport, reading options, and the handle to release once it stops."""


@dataclass(frozen=True, slots=True)
class Raw:
    """A payload already serialized as JSON, spliced into the envelope verbatim.

    Listings serialize once through the engine's own serializer and cross the boundary
    as text so a record dump is never parsed back into Python objects just to be
    re-serialized into the envelope.
    """

    text: str
    """The payload's complete JSON text."""


def operation(name: str):
    """Register an async operation under its name."""

    def register[T: Callable[..., Any]](function: T) -> T:
        _OPERATIONS[name] = function
        return function

    return register


def stream(name: str):
    """Register an async generator of serialized messages under its name."""

    def register[T: Callable[..., Any]](function: T) -> T:
        _STREAMS[name] = function
        return function

    return register


class Host:
    """The engine behind the native server's host interface."""

    def __init__(self, engine: Engine) -> None:
        self._engine = engine
        self._streams: dict[int, AsyncIterator[str]] = {}
        self._chunks: dict[int, AsyncIterator[bytes]] = {}
        self._releases: dict[int, Callable[[], Awaitable[Any]]] = {}
        self._pulls: dict[int, asyncio.Task[Any]] = {}
        self._handles = count(1)
        self._setup = asyncio.Lock()
        self._reset_requests = PasswordResetRequests()

    @property
    def engine(self) -> Engine:
        return self._engine

    async def user(self, id: UUID) -> str:
        """Look up a user by ID for the server's identity resolution."""
        return _record(await self._engine.users.get(id))

    async def verify_login(self, username: str, password: str) -> str:
        """Check a username and password, answering with the user when they match."""
        user = await self._engine.users.where(User.username == username).first()
        if user is None or not await self._engine.verify_password(password, user.password):
            return _record(None)

        return _record(user)

    async def has_users(self) -> str:
        """Answer whether any user exists, which closes first-account setup."""
        return json.dumps({"ok": await self._any_user()})

    async def _any_user(self) -> bool:
        return await self._engine.users.where().first() is not None

    async def create_first_user(self, username: str, email: str, password: str, admin: bool) -> str:
        """Create the first user, answering with nobody once one exists.

        The lock makes checking and creating one step for every listener sharing this host.
        """
        try:
            async with self._setup:
                if await self._any_user():
                    return _record(None)

                data = {"username": username, "email": email, "password": password, "admin": admin}
                user = await self._engine.users.create(validate(User.Create, data))

            return _record(user)
        except Error as error:
            return _failure(error)

    async def invited_user(self, token: str) -> str:
        """Answer with the user an unexpired invite belongs to, nobody for any other token."""
        try:
            invite = await self._engine.user_invites.find(token)
            user = None if invite is None else await self._engine.users.get(invite.user_id)
            return _record(None if user is None or user.disabled else user)
        except Error as error:
            return _failure(error)

    async def accept_invite(self, token: str, password: str) -> str:
        """Set an invited user's password, answering with nobody when the token is not usable."""
        try:
            password = validate(Password, password)
            return _record(await self._engine.user_invites.accept(token, password))
        except Error as error:
            return _failure(error)

    async def password_resets(self) -> str:
        """Answer whether users can ask for a password reset by mail."""
        return json.dumps({"ok": self._engine.mail is not None})

    async def request_password_reset(self, login: str) -> str:
        """Mail a password reset to the user `login` names, saying nothing about who that is.

        A failure is logged rather than answered because the caller has already been told
        the request was taken.
        """
        try:
            await self._reset_requests.request(self._engine, login)
        except Error as error:
            self._engine.log.warning(f"Failed to handle a password reset request. {error}")

        return json.dumps({"ok": None})

    async def reset_user(self, token: str) -> str:
        """Answer with the user an unexpired reset belongs to, nobody for any other token."""
        try:
            reset = await self._engine.user_password_resets.find(token)
            user = None if reset is None else await self._engine.users.get(reset.user_id)
            return _record(None if user is None or user.disabled else user)
        except Error as error:
            return _failure(error)

    async def accept_reset(self, token: str, password: str) -> str:
        """Set a new password from a reset, answering with nobody when the token is not usable."""
        try:
            password = validate(Password, password)
            return _record(await self._engine.user_password_resets.accept(token, password))
        except Error as error:
            return _failure(error)

    async def change_password(self, id: UUID, old_password: str, new_password: str) -> str:
        """Replace a user's password, refusing when the old one does not match."""
        try:
            user = await self._engine.users.get(id)
            if user is None or not await self._engine.verify_password(old_password, user.password):
                return _record(None)

            await self._engine.users.where(User.id == id).update(
                validate(User.Update, {"password": new_password})
            )
            return _record(await self._engine.users.get(id))
        except Error as error:
            return _failure(error)

    async def operate(self, name: str, arguments: str) -> str:
        """Run one named operation, answering with its result envelope."""
        try:
            handler = _OPERATIONS.get(name)
            if handler is None:
                raise NotFoundError()

            payload = await handler(self, json.loads(arguments))
            if isinstance(payload, Served):
                return json.dumps({"response": payload.description})

            if isinstance(payload, Live):
                return json.dumps({"live": payload.source})

            if isinstance(payload, Raw):
                return '{"ok":' + payload.text + "}"

            return json.dumps({"ok": payload})
        except Error as error:
            return _failure(error)
        except ValidationError as error:
            # An operation validates its own arguments so a validation failure is a bad
            # request rather than an internal one, reported with its problems in the
            # wire contract's shape.
            return _failure(ValidationFailedError(problems=ValidationProblem.extract(error)))
        except Exception as error:  # noqa: BLE001
            del error
            return _failure(HTTPError(status=500))

    async def stream_open(self, name: str, arguments: str) -> str:
        """Open a stream, answering with the handle its messages arrive under."""
        try:
            opener = _STREAMS.get(name)
            if opener is None:
                raise NotFoundError()

            iterator = opener(self, json.loads(arguments))
            handle = next(self._handles)
            self._streams[handle] = iterator
            return json.dumps({"ok": handle})
        except ValidationError as error:
            return json.dumps(
                {
                    "close": _close_of(
                        ValidationFailedError(problems=ValidationProblem.extract(error))
                    )
                }
            )
        except Error as error:
            return json.dumps({"close": _close_of(error)})
        except Exception as error:  # noqa: BLE001
            return json.dumps({"close": {"code": 1011, "reason": str(error)[:120]}})

    async def stream_next(self, handle: int) -> str:
        """Await the next message on a stream, reporting its end or its failure."""
        iterator = self._streams.get(handle)
        if iterator is None:
            return json.dumps({"end": True})

        try:
            return json.dumps({"message": await self._pull(handle, iterator)})
        except StopAsyncIteration:
            return json.dumps({"end": True})
        except Error as error:
            return json.dumps({"close": _close_of(error)})
        except Exception as error:  # noqa: BLE001
            return json.dumps({"close": {"code": 1011, "reason": str(error)[:120]}})

    async def serve(self, output: BaseOutput) -> Served:
        """Describe a media output for the server, which produces its body itself.

        A file names its path so its bytes never cross the boundary. A stream opens here
        and registers its chunks under the description's handle for the server to pull.
        Either way the server releases the handle once the body ends, which closes the
        stream and runs the output's exit hook so a client that leaves early still
        triggers the cleanup.

        Raises:
            ProcedureInternalError: If the output is not a kind the server can serve.
        """
        from ceres.component import FileOutput, StreamingOutput

        handle = next(self._handles)
        if isinstance(output, FileOutput):
            description = _file_description(output)
            if output.on_exit is not None:
                self._releases[handle] = output.on_exit
        elif isinstance(output, StreamingOutput):
            exit_stack = AsyncExitStack()
            await exit_stack.enter_async_context(output)
            self._chunks[handle] = _streaming_chunks(output)
            self._releases[handle] = exit_stack.aclose
            description = {
                "status": output.http_status,
                "headers": _headers(output.http_headers, output.media, output.http_filename),
            }
        else:
            raise ProcedureInternalError(
                exception=trace(TypeError(f"{type(output).__name__} is not a servable output"))
            )

        return Served({**description, "handle": handle})

    def live(self, output: LiveOutput) -> Live:
        """Describe the source a live output reads, for the server to play over WebRTC.

        The output stays registered under the description's handle, which the server closes
        once the source stops playing so the procedure call that returned it ends then.
        """
        handle = next(self._handles)

        async def close() -> None:
            async with output:
                pass

        self._releases[handle] = close
        return Live({**asdict(output.source), "handle": handle})

    async def next_chunk(self, handle: int) -> bytes | None:
        """Await the next chunk of a served body, `None` once it ends."""
        chunks = self._chunks.get(handle)
        if chunks is None:
            return None

        try:
            return await self._pull(handle, chunks)
        except StopAsyncIteration:
            return None

    async def _pull[T](self, handle: int, iterator: AsyncIterator[T]) -> T:
        """Await an iterator's next item where `stream_close` can cancel the wait.

        The item comes from an inner task that is cancelled at most once, since a second
        cancellation would interrupt the iterator's own cleanup. Both the server dropping its
        call and `stream_close` cancel through `_stop_pull`, and `stream_close` waits for
        the inner task to end before it closes the iterator.
        """
        pull: asyncio.Task[T] = asyncio.ensure_future(anext(iterator))
        self._pulls[handle] = pull
        pull.add_done_callback(lambda _: self._forget_pull(handle, pull))
        try:
            return await asyncio.shield(pull)
        except asyncio.CancelledError:
            _stop_pull(pull)
            raise

    def _forget_pull(self, handle: int, pull: asyncio.Task[Any]) -> None:
        if self._pulls.get(handle) is pull:
            del self._pulls[handle]
        # A pull whose caller was cancelled has nobody to read its failure.
        if not pull.cancelled():
            pull.exception()

    async def stream_close(self, handle: int) -> None:
        """Release whatever a handle names, a message stream, a body, or an exit hook.

        A handle can name any combination of the three, and each releases even when
        another fails because an exit hook has to run whatever ended the body.
        """
        pull = self._pulls.get(handle)
        if pull is not None:
            _stop_pull(pull)
            await asyncio.wait([pull])

        iterator: AsyncIterator[Any] | None = self._streams.pop(handle, None)
        if iterator is None:
            iterator = self._chunks.pop(handle, None)

        closer = getattr(iterator, "aclose", None)
        if closer is not None:
            try:
                await closer()
            except Exception:  # noqa: BLE001, S110
                pass

        release = self._releases.pop(handle, None)
        if release is not None:
            try:
                await release()
            except Exception:  # noqa: BLE001, S110
                pass


def _stop_pull(pull: asyncio.Task[Any]) -> None:
    """Cancel a pull once, leaving one already cancelling to finish its cleanup."""
    if not pull.done() and not pull.cancelling():
        pull.cancel()


def _file_description(output: FileOutput) -> dict[str, Any]:
    """Describe a file output, naming its path for the server to stream.

    Stat the file here so a missing one fails as a refusal, before any of the response
    has been sent, rather than truncating a body already on its way.
    """
    from mimetypes import guess_type

    status = output.path.stat()
    media = output.media or guess_type(output.path.name)[0]
    headers = _headers(output.http_headers, media, output.http_filename)
    if not _declares(headers, "content-length"):
        headers.append(["content-length", str(status.st_size)])

    return {
        "status": output.http_status,
        "headers": headers,
        "file": str(output.path),
    }


async def _streaming_chunks(output: StreamingOutput) -> AsyncIterator[bytes]:
    """Yield an open streaming output's chunks as bytes."""
    async for chunk in output:
        yield bytes(chunk)


def _headers(
    declared: Mapping[str, str] | None, media: str | None, filename: str | None
) -> list[list[str]]:
    """The response's headers, the content type and disposition added only when undeclared."""
    headers = [[name, value] for name, value in (declared or {}).items()]
    if media is not None and not _declares(headers, "content-type"):
        headers.append(["content-type", media])

    if filename is not None and not _declares(headers, "content-disposition"):
        headers.append(["content-disposition", _disposition(filename)])

    return headers


def _declares(headers: list[list[str]], name: str) -> bool:
    """Whether a header is already declared, compared without case."""
    return any(declared.lower() == name for declared, _ in headers)


def _disposition(filename: str) -> str:
    """The content disposition naming a download, encoded when the name is not ASCII."""
    try:
        filename.encode("ascii")
    except UnicodeEncodeError:
        from urllib.parse import quote

        return f"attachment; filename*=utf-8''{quote(filename)}"

    return f'attachment; filename="{filename}"'


def _record(user: User | None) -> str:
    """The envelope carrying a user record, or its absence."""
    if user is None:
        return json.dumps({"ok": None})

    payload = json.loads(to_json(user, exclude={"password": True}))
    return json.dumps(
        {
            "ok": {
                "id": str(user.id),
                "admin": user.admin,
                "disabled": user.disabled,
                "password": str(user.password),
                "payload": payload,
            }
        }
    )


def _failure(error: Error) -> str:
    """The envelope carrying a typed refusal, with its status and serialized form.

    A generic HTTP error carries the status it stands for on the instance rather than on
    its class, which is the status it serves under.
    """
    from ceres.error import HTTPError, simplify

    if isinstance(error, HTTPError):
        status = error.status
    else:
        status = error.__error_status_code__

    return json.dumps(
        {"error": {"status": status, "envelope": json.loads(to_json(simplify(error)))}}
    )


def _close_of(error: Error) -> dict[str, Any]:
    """The close code and reason a stream failure reports.

    A refusal the caller could have avoided closes with a policy violation carrying the
    error, and anything else reports an internal failure, matching the codes the socket
    routes have always sent.
    """
    from ceres.error import simplify

    policy = isinstance(error, NotFoundError | NotAuthenticatedError | ProcedureInternalError)
    return {"code": 1008 if policy else 1011, "reason": to_json(simplify(error))}
