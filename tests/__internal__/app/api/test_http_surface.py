"""HTTP-level pins of the API's wire behavior.

Every test here goes through the full ASGI stack, middleware, routing, and dependency
resolution included because the rest of the app suite calls handler functions directly
and leaves the wire behavior unpinned. A server port must pass this file unchanged.
"""

import json
import re
from collections.abc import AsyncIterator, Awaitable, Callable, Sequence
from contextlib import asynccontextmanager
from datetime import UTC, datetime, timedelta
from pathlib import Path
from typing import Any, NamedTuple
from uuid import uuid4

import httpx
import pytest

from ceres import Bound, Component, Engine, Mount, listener, query
from ceres.__internal__.mail import EngineMail
from ceres.address import Address
from ceres.component import FileOutput, StreamingOutput
from ceres.config import ComponentConfig, Config
from ceres.data import to_json, validate
from ceres.event import (
    Event,
    ProcedureCancelledEvent,
    ProcedureCompletedEvent,
    ProcedureExceptionEvent,
)
from ceres.message import Message, MessageDirection
from ceres.particle import Particle
from ceres.rtsp import rtsp
from ceres.timing import utc
from ceres.user import User
from ceres.user_invite import UserInvite
from tests.testing import rtsp_server, wait_for_condition

ADMIN_PASSWORD = "correct horse battery staple"
VIEWER_PASSWORD = "viewer password"


class _Probe(Component):
    """A component with a public query, for the anonymous procedure-call routes."""

    @query(permit="public")
    async def ping(self, text: str = "pong") -> str:
        return text


_media: dict[str, Any] = {}
"""What the media component serves, and which of its exit hooks have run."""


def _exit(name: str) -> Callable[[], Awaitable[None]]:
    """An exit hook recording that it ran, under its procedure's name."""

    async def hook() -> None:
        _media.setdefault("exited", []).append(name)

    return hook


class _Media(Component):
    """A component whose queries answer with media, for the described-response path."""

    @listener(local=True)
    def on__event(self, event: Event) -> None:
        if isinstance(
            event, ProcedureCompletedEvent | ProcedureCancelledEvent | ProcedureExceptionEvent
        ):
            _media.setdefault("ended", []).append((event.procedure, event.type))

    @query(permit="public")
    async def download(self) -> FileOutput:
        return FileOutput(_media["path"], http_filename="export.csv", on_exit=_exit("download"))

    @query(permit="public", media="text/csv")
    async def rows(self) -> StreamingOutput:
        async def chunks() -> AsyncIterator[bytes]:
            yield b"a,b\n"
            for index in range(3):
                yield f"{index},{index * 2}\n".encode()

        return StreamingOutput(chunks, "text/csv", http_filename="rows.csv", on_exit=_exit("rows"))

    @query(permit="public", media="application/octet-stream")
    async def endless(self) -> StreamingOutput:
        async def chunks() -> AsyncIterator[bytes]:
            import asyncio

            try:
                yield b"x" * 4096
                # The client leaves while a pull waits here, so the cancellation lands mid-pull.
                await asyncio.sleep(30)
            finally:
                # Cleanup that awaits, which a second cancellation would cut short.
                await asyncio.sleep(0.01)
                _media.setdefault("exited", []).append("endless producer")

        return StreamingOutput(chunks, "application/octet-stream", on_exit=_exit("endless"))

    @query(permit="public", media="application/octet-stream")
    async def broken(self) -> StreamingOutput:
        async def chunks() -> AsyncIterator[bytes]:
            yield b"x" * 4096
            raise ConnectionError("the source is gone")

        return StreamingOutput(chunks, "application/octet-stream", on_exit=_exit("broken"))

    @query(permit="public", media="video/mp4")
    async def video(self) -> StreamingOutput:
        return await rtsp(_media["video"])

    @query(permit="public")
    async def hold(self) -> str:
        import asyncio

        _media["holding"].set()
        await asyncio.sleep(30)
        return "held"


async def _ended(procedure: str) -> list[str]:
    """How a served procedure's call ended, giving the release its moment to arrive."""
    import asyncio

    for _ in range(50):
        await _media["component"].system.settle()
        ended = [kind for name, kind in _media.get("ended", []) if name == procedure]
        if ended:
            return ended

        await asyncio.sleep(0.02)

    return []


async def _exited(name: str) -> bool:
    """Whether an exit hook has run, giving the release its moment to arrive."""
    import asyncio

    for _ in range(50):
        if name in _media.get("exited", []):
            return True

        await asyncio.sleep(0.02)

    return False


@asynccontextmanager
async def _serve(
    *,
    authentication: bool = True,
    allow_impersonate: bool = False,
    probe: bool = False,
    media: bool = False,
    cli_token: str | None = None,
    database_path: Path | None = None,
    log: object = None,
    components: Sequence[Component] = (),
    setup_code: str | None = None,
    email: bool = False,
) -> AsyncIterator[tuple[Engine, httpx.AsyncClient]]:
    """Serve an engine natively on a loopback port and yield a client against it.

    Requests travel over real TCP through the native server so routing, middleware,
    authentication, and serialization are all exercised as deployed. `email` configures a mail
    server nothing listens on, for tests that record mail through the `mailbox` fixture.
    """
    import asyncio

    # Operations register on import, the same way the engine's server loads them.
    import ceres.__internal__.app.operations  # noqa: F401
    from ceres.__internal__.app.host import Host
    from ceres.__internal__.core import NativeServer

    engine = Engine()

    server: dict[str, Any] = {}
    if authentication:
        server["authentication"] = {
            "secret": "an-adequately-long-test-signing-secret",
            "allow_impersonate": allow_impersonate,
        }

    server["http"] = {"port": 0}
    server["webrtc"] = {"port": 0}
    configuration: dict[str, Any] = {"components": [], "server": server}
    if database_path is not None:
        # A file-backed database carries a native record store so its record routes and
        # authentication gate serve without Python.
        configuration["database"] = {"type": "sqlite", "path": str(database_path)}

    if email:
        configuration["console"] = {"url": "https://ceres.example.com", "title": "Probe"}
        configuration["email"] = {"host": "127.0.0.1", "port": 9, "sender": "ceres@example.com"}

    await engine.load(validate(Config, configuration), checks=())
    await engine.database.migrate()
    if probe:
        engine.attach(_Probe(__with_name__="probe"))

    if media:
        _media["exited"] = []
        _media["ended"] = []
        _media["holding"] = asyncio.Event()
        _media["component"] = _Media(__with_name__="media")
        engine.attach(_media["component"])
        # Started so its listener records how each call ended.
        _media["component"].system.start()

    for component in components:
        engine.attach(component)
        component.system.start()

    # Nothing runs the engine here, so this marks its components started as `__run__` does.
    engine._started.set()  # pyright: ignore[reportPrivateUsage]

    host = Host(engine)
    records = engine.database._reader()
    console = Path(__file__).parent.parent.parent.parent.parent / "ceres" / "static" / "console"
    if cli_token is None:
        native = NativeServer.web(
            host,
            engine.config.server,
            console,
            console / "favicon.ico",
            console / "favicon.png",
            console / "favicon.svg",
            tls=False,
            records=records,
            log=log,
            setup_code=setup_code,
        )
    else:
        native = NativeServer.cli(host, engine.config.server, cli_token, records)

    serving = asyncio.ensure_future(native.serve())
    async with httpx.AsyncClient(base_url=f"http://127.0.0.1:{native.port}") as client:
        try:
            yield engine, client
        finally:
            native.stop(0.2)
            try:
                await asyncio.wait_for(serving, 3)
            except Exception:  # noqa: BLE001
                pass

            if media:
                await _media["component"].system.stop()

            for component in components:
                await component.system.stop()

            await engine.database.dispose()


async def _create_user(engine: Engine, username: str, password: str, admin: bool = False) -> User:
    return await engine.database.users.create(
        User.Create(username=username, email=f"{username}@test.com", password=password, admin=admin)
    )


async def _login(client: httpx.AsyncClient, username: str, password: str) -> dict[str, Any]:
    response = await client.post(
        "/api/auth/login", json={"username": username, "password": password}
    )
    assert response.status_code == 200
    return response.json()


def _bearer(identity: dict[str, Any]) -> dict[str, str]:
    return {"Authorization": f"Bearer {identity['token']}"}


async def test_alive_responds_empty() -> None:
    async with _serve() as (_, client):
        response = await client.get("/api/alive")
        assert response.status_code == 200
        assert response.content == b""


async def test_the_api_root_redirects_to_the_openapi_document() -> None:
    async with _serve() as (_, client):
        response = await client.get("/api")
        assert response.status_code == 307
        assert response.headers["location"] == "/api/openapi.json"


async def test_unknown_api_paths_return_the_error_envelope() -> None:
    """`GET` hits the API catch-all, other methods fall through to the static mount."""
    async with _serve() as (_, client):
        response = await client.get("/api/does-not-exist")
        assert response.status_code == 404
        body = response.json()
        assert body["__error__"] is True
        assert body["type"] == "not-found-error"

        response = await client.post("/api/does-not-exist")
        assert response.status_code == 405
        body = response.json()
        assert body["__error__"] is True
        assert body["type"] == "http-error"


async def test_login_issues_an_identity_the_header_authenticates() -> None:
    async with _serve() as (engine, client):
        user = await _create_user(engine, "admin", ADMIN_PASSWORD, admin=True)
        identity = await _login(client, "admin", ADMIN_PASSWORD)
        assert identity["user"]["id"] == str(user.id)
        assert identity["token"]
        assert "password" not in identity["user"]

        response = await client.get("/api/auth/me", headers=_bearer(identity))
        assert response.status_code == 200
        assert response.json()["user"]["id"] == str(user.id)


async def test_bad_credentials_are_refused() -> None:
    async with _serve() as (engine, client):
        await _create_user(engine, "admin", ADMIN_PASSWORD, admin=True)
        response = await client.post(
            "/api/auth/login", json={"username": "admin", "password": "wrong"}
        )
        assert response.status_code == 401
        assert response.json()["type"] == "bad-credentials-error"


_ACCOUNT = {"username": "first", "email": "first@example.com", "password": ADMIN_PASSWORD}


async def test_an_engine_without_authentication_offers_no_setup() -> None:
    async with _serve(authentication=False) as (_engine, client):
        assert (await client.get("/api/auth/features")).json()["setup"] is None
        response = await client.post("/api/auth/setup", json=_ACCOUNT)
        assert response.json()["type"] == "authentication-disabled-error"


async def test_the_first_account_is_created_from_this_machine_once() -> None:
    async with _serve() as (engine, client):
        setup = (await client.get("/api/auth/features")).json()["setup"]
        assert setup["code"] is False

        response = await client.post("/api/auth/setup", json=_ACCOUNT)
        assert response.status_code == 200
        assert response.json()["user"]["admin"] is True
        assert (await client.get("/api/auth/features")).json()["setup"] is None

        response = await client.post("/api/auth/setup", json={**_ACCOUNT, "username": "second"})
        assert response.status_code == 409
        assert response.json()["type"] == "setup-closed-error"
        assert await engine.users.count() == 1


async def test_setup_through_a_proxy_needs_the_setup_code() -> None:
    forwarded = {"X-Forwarded-For": "203.0.113.7"}
    async with _serve(setup_code="K7QM-2X9T") as (_engine, client):
        features = (await client.get("/api/auth/features", headers=forwarded)).json()
        assert features["setup"] == {"code": True, "username": None}, features

        response = await client.post(
            "/api/auth/setup",
            json={**_ACCOUNT, "admin": False, "code": "k7qm2x9t"},
            headers=forwarded,
        )
        assert response.status_code == 200
        assert response.json()["user"]["admin"] is False


async def test_an_invited_user_sets_their_password_once() -> None:
    async with _serve() as (engine, client):
        await _create_user(engine, "admin", ADMIN_PASSWORD, admin=True)
        admin = _bearer(await _login(client, "admin", ADMIN_PASSWORD))

        response = await client.post(
            "/api/users/invite",
            json={"username": "guest", "email": "guest@example.com"},
            headers=admin,
        )
        assert response.status_code == 201
        issued = response.json()
        assert issued["user"]["username"] == "guest"
        assert "password" not in issued["user"]

        listed = (await client.get("/api/user-invites", headers=admin)).json()
        assert [invite["user_id"] for invite in listed] == [issued["user"]["id"]]
        assert "token" not in listed[0]

        response = await client.post(
            "/api/auth/login", json={"username": "guest", "password": "chosen"}
        )
        assert response.status_code == 401

        token = issued["token"]
        response = await client.post("/api/auth/invite/check", json={"token": token})
        assert response.json() == {"username": "guest", "email": "guest@example.com"}

        response = await client.post(
            "/api/auth/invite", json={"token": token, "password": "chosen"}
        )
        assert response.status_code == 200
        assert response.json()["user"]["username"] == "guest"
        await _login(client, "guest", "chosen")

        for path, body in [
            ("/api/auth/invite", {"token": token, "password": "again"}),
            ("/api/auth/invite/check", {"token": token}),
        ]:
            response = await client.post(path, json=body)
            assert response.status_code == 410
            assert response.json()["type"] == "invite-invalid-error"


async def test_a_new_invite_link_replaces_the_old_one() -> None:
    async with _serve() as (engine, client):
        await _create_user(engine, "admin", ADMIN_PASSWORD, admin=True)
        guest = await _create_user(engine, "guest", "original")
        admin = _bearer(await _login(client, "admin", ADMIN_PASSWORD))

        first = (await client.post(f"/api/users/{guest.id}/invite", headers=admin)).json()
        second = (await client.post(f"/api/users/{guest.id}/invite", headers=admin)).json()

        response = await client.post("/api/auth/invite/check", json={"token": first["token"]})
        assert response.status_code == 410
        response = await client.post(
            "/api/auth/invite", json={"token": second["token"], "password": "replaced"}
        )
        assert response.status_code == 200
        await _login(client, "guest", "replaced")


async def test_an_expired_or_disabled_invite_is_refused() -> None:
    async with _serve() as (engine, client):
        expired = await _create_user(engine, "expired", "unknown")
        disabled = await _create_user(engine, "disabled", "unknown")
        expired_token = await engine.user_invites.issue(expired.id)
        disabled_token = await engine.user_invites.issue(disabled.id)
        await engine.user_invites.where(UserInvite.user_id == expired.id).update(
            {"expires": utc() - timedelta(seconds=1)}
        )
        await engine.users.where(User.id == disabled.id).update({"disabled": True})

        for token in [expired_token, disabled_token, "unknown"]:
            response = await client.post(
                "/api/auth/invite", json={"token": token, "password": "chosen"}
            )
            assert response.status_code == 410, token


class _Mail(NamedTuple):
    recipient: str
    subject: str
    body: str

    def link_token(self, kind: str) -> str:
        match = re.search(rf"/login\?{kind}=([\w-]+)", self.body)
        assert match is not None, self.body
        return match[1]


@pytest.fixture
def mailbox(monkeypatch: pytest.MonkeyPatch) -> list[_Mail]:
    """Collect the mail engines send instead of reaching a mail server."""
    sent: list[_Mail] = []

    async def send(self: EngineMail, recipient: str, subject: str, body: str) -> None:
        sent.append(_Mail(recipient, subject, body))

    monkeypatch.setattr(EngineMail, "send", send)
    return sent


async def test_a_mailed_password_reset_sets_a_new_password_once(mailbox: list[_Mail]) -> None:
    async with _serve(email=True) as (engine, client):
        await _create_user(engine, "viewer", VIEWER_PASSWORD)
        features = (await client.get("/api/auth/features")).json()
        assert features["reset"] is True

        response = await client.post("/api/auth/reset/request", json={"login": "viewer@test.com"})
        assert response.status_code == 202
        await wait_for_condition("the reset is mailed", lambda: len(mailbox) == 1, 5)
        [mail] = mailbox
        assert mail.recipient == "viewer@test.com"
        assert "https://ceres.example.com/login?reset=" in mail.body
        token = mail.link_token("reset")

        response = await client.post("/api/auth/reset/check", json={"token": token})
        assert response.json() == {"username": "viewer"}
        response = await client.post(
            "/api/auth/reset", json={"token": token, "password": "a newer password"}
        )
        assert response.status_code == 200
        assert response.json()["user"]["username"] == "viewer"
        await _login(client, "viewer", "a newer password")

        response = await client.post("/api/auth/reset", json={"token": token, "password": "again"})
        assert response.status_code == 410
        assert response.json()["type"] == "reset-invalid-error"


async def test_a_reset_request_says_nothing_and_mails_each_user_once_a_while(
    mailbox: list[_Mail],
) -> None:
    async with _serve(email=True) as (engine, client):
        await _create_user(engine, "first", VIEWER_PASSWORD)
        await _create_user(engine, "second", VIEWER_PASSWORD)

        for login in ["nobody", "nobody@", "first", "first", "Second@Test.com"]:
            response = await client.post("/api/auth/reset/request", json={"login": login})
            assert (response.status_code, response.content) == (202, b"")

        await wait_for_condition(
            "the second user's reset is mailed",
            lambda: any(mail.recipient == "second@test.com" for mail in mailbox),
            5,
        )
        assert sorted(mail.recipient for mail in mailbox) == ["first@test.com", "second@test.com"]


async def test_an_administrator_issues_a_reset_and_invites_by_mail(mailbox: list[_Mail]) -> None:
    async with _serve(email=True) as (engine, client):
        await _create_user(engine, "admin", ADMIN_PASSWORD, admin=True)
        viewer = await _create_user(engine, "viewer", VIEWER_PASSWORD)
        admin = _bearer(await _login(client, "admin", ADMIN_PASSWORD))

        issued = (await client.post(f"/api/users/{viewer.id}/reset", headers=admin)).json()
        assert issued["mailed"] is True
        invited = await client.post(
            "/api/users/invite",
            json={"username": "guest", "email": "guest@test.com"},
            headers=admin,
        )
        assert invited.json()["mailed"] is True

        assert [mail.recipient for mail in mailbox] == ["viewer@test.com", "guest@test.com"]
        assert mailbox[0].link_token("reset") == issued["token"]
        assert mailbox[1].link_token("invite") == invited.json()["token"]


async def test_without_mail_an_administrator_still_gets_the_reset_link() -> None:
    async with _serve() as (engine, client):
        await _create_user(engine, "admin", ADMIN_PASSWORD, admin=True)
        viewer = await _create_user(engine, "viewer", VIEWER_PASSWORD)
        admin = _bearer(await _login(client, "admin", ADMIN_PASSWORD))
        assert (await client.get("/api/auth/features")).json()["reset"] is False

        issued = (await client.post(f"/api/users/{viewer.id}/reset", headers=admin)).json()
        assert issued["mailed"] is False
        response = await client.post(
            "/api/auth/reset", json={"token": issued["token"], "password": "a newer password"}
        )
        assert response.status_code == 200

        viewer_session = _bearer(await _login(client, "viewer", "a newer password"))
        response = await client.post(f"/api/users/{viewer.id}/reset", headers=viewer_session)
        assert response.status_code == 403


async def test_only_an_administrator_invites() -> None:
    async with _serve() as (engine, client):
        await _create_user(engine, "member", ADMIN_PASSWORD)
        member = _bearer(await _login(client, "member", ADMIN_PASSWORD))
        response = await client.post(
            "/api/users/invite",
            json={"username": "guest", "email": "guest@example.com"},
            headers=member,
        )
        assert response.status_code == 403
        assert (await client.get("/api/user-invites", headers=member)).status_code == 403


async def test_the_authorization_cookie_authenticates_and_logs_out() -> None:
    async with _serve() as (engine, client):
        user = await _create_user(engine, "admin", ADMIN_PASSWORD, admin=True)
        response = await client.post(
            "/api/auth/login",
            json={"username": "admin", "password": ADMIN_PASSWORD, "cookie": "insecure"},
        )
        assert response.status_code == 200
        assert "Authorization" in response.cookies

        response = await client.get("/api/auth/me")
        assert response.status_code == 200
        assert response.json()["user"]["id"] == str(user.id)

        response = await client.post("/api/auth/logout", json={})
        assert response.status_code == 200

        response = await client.get("/api/auth/me")
        assert response.status_code == 401


async def test_the_header_outranks_the_cookie() -> None:
    async with _serve() as (engine, client):
        await _create_user(engine, "admin", ADMIN_PASSWORD, admin=True)
        viewer = await _create_user(engine, "viewer", VIEWER_PASSWORD)

        response = await client.post(
            "/api/auth/login",
            json={"username": "admin", "password": ADMIN_PASSWORD, "cookie": "insecure"},
        )
        assert response.status_code == 200

        viewer_identity = await _login(client, "viewer", VIEWER_PASSWORD)
        response = await client.get("/api/auth/me", headers=_bearer(viewer_identity))
        assert response.status_code == 200
        assert response.json()["user"]["id"] == str(viewer.id)


async def test_impersonation_survives_token_reparsing() -> None:
    """The impersonation marker must come back from the token itself, not only from the
    impersonate response so the console still knows after a reload.
    """
    async with _serve(allow_impersonate=True) as (engine, client):
        admin = await _create_user(engine, "admin", ADMIN_PASSWORD, admin=True)
        viewer = await _create_user(engine, "viewer", VIEWER_PASSWORD)
        identity = await _login(client, "admin", ADMIN_PASSWORD)

        response = await client.post(
            "/api/auth/impersonate",
            json={"user_id": str(viewer.id)},
            headers=_bearer(identity),
        )
        assert response.status_code == 200
        impersonated = response.json()
        assert impersonated["user"]["id"] == str(viewer.id)
        assert impersonated["impersonated_by"] == str(admin.id)

        response = await client.get("/api/auth/me", headers=_bearer(impersonated))
        assert response.status_code == 200
        assert response.json()["impersonated_by"] == str(admin.id)


async def test_single_component_statuses_are_reachable() -> None:
    async with _serve(probe=True) as (engine, client):
        await _create_user(engine, "admin", ADMIN_PASSWORD, admin=True)
        identity = await _login(client, "admin", ADMIN_PASSWORD)

        response = await client.get("/api/statuses/@probe", headers=_bearer(identity))
        assert response.status_code == 200
        assert response.json()["address"] == "@probe"

        response = await client.get("/api/statuses/@missing", headers=_bearer(identity))
        assert response.status_code == 404


async def test_component_config_names_fields_as_the_yaml_does() -> None:
    async with _serve() as (engine, client):
        config = validate(ComponentConfig, {"name": "probe", "class": f"{__name__}._Probe"})
        engine.attach(_Probe(__with_name__="probe", __with_config__=config))
        await _create_user(engine, "admin", ADMIN_PASSWORD, admin=True)
        identity = await _login(client, "admin", ADMIN_PASSWORD)

        response = await client.get("/api/components/@probe/config", headers=_bearer(identity))

        assert response.status_code == 200
        assert response.json() == {"name": "probe", "class": f"{__name__}._Probe"}


async def test_statuses_and_statistics_require_authentication() -> None:
    async with _serve(probe=True) as (engine, client):
        assert (await client.get("/api/statuses")).status_code == 401
        assert (await client.get("/api/statistics")).status_code == 401

        await _create_user(engine, "admin", ADMIN_PASSWORD, admin=True)
        identity = await _login(client, "admin", ADMIN_PASSWORD)
        response = await client.get("/api/statuses", headers=_bearer(identity))
        assert response.status_code == 200
        assert [status["address"] for status in response.json()] == ["@probe"]

        assert (await client.get("/api/statistics", headers=_bearer(identity))).status_code == 200


async def test_procedure_listings_require_authentication() -> None:
    async with _serve(probe=True) as (engine, client):
        for namespace in ("procedures", "queries", "actions"):
            response = await client.get(f"/api/components/@probe/{namespace}")
            assert response.status_code == 401

        await _create_user(engine, "admin", ADMIN_PASSWORD, admin=True)
        identity = await _login(client, "admin", ADMIN_PASSWORD)
        response = await client.get("/api/components/@probe/queries", headers=_bearer(identity))
        assert response.status_code == 200
        assert "ping" in {binding["name"] for binding in response.json()}


async def test_public_procedures_call_anonymously() -> None:
    """A public procedure is callable without credentials, by POST body and by GET query
    parameters alike.
    """
    async with _serve(probe=True) as (_, client):
        response = await client.post(
            "/api/components/@probe/queries/ping/call", json={"text": "hello"}
        )
        assert response.status_code == 200
        assert response.json() == "hello"

        response = await client.get("/api/components/@probe/queries/ping/call?text=hi")
        assert response.status_code == 200
        assert response.json() == "hi"


async def test_a_call_by_query_reads_the_arguments_parameter() -> None:
    """The `arguments` parameter carries a JSON object, with plain parameters over it."""
    async with _serve(probe=True) as (_, client):
        response = await client.get(
            '/api/components/@probe/queries/ping/call?arguments={"text": "encoded"}'
        )
        assert response.status_code == 200
        assert response.json() == "encoded"

        # A plain parameter wins over the same name inside `arguments`.
        response = await client.get(
            '/api/components/@probe/queries/ping/call?arguments={"text": "encoded"}&text=plain'
        )
        assert response.status_code == 200
        assert response.json() == "plain"

        response = await client.get("/api/components/@probe/queries/ping/call?arguments=[1]")
        assert response.status_code == 400


async def test_disabling_authentication_admits_the_user_routes() -> None:
    """An unrestricted context has no user, which the routes taking one still admit."""
    async with _serve(authentication=False) as (_, client):
        assert (await client.get("/api/workspaces")).status_code == 200
        assert (await client.get("/api/users")).status_code == 200
        assert (await client.get("/api/statuses")).status_code == 200


async def test_updating_a_missing_user_is_not_found() -> None:
    async with _serve() as (engine, client):
        await _create_user(engine, "admin", ADMIN_PASSWORD, admin=True)
        identity = await _login(client, "admin", ADMIN_PASSWORD)

        response = await client.patch(
            f"/api/users/{uuid4()}", json={"email": "new@test.com"}, headers=_bearer(identity)
        )
        assert response.status_code == 404
        assert response.json()["type"] == "not-found-error"


async def test_group_membership_routes_require_the_group() -> None:
    """Listing or adding members refuses when no group carries the ID in the path."""
    async with _serve() as (engine, client):
        await _create_user(engine, "admin", ADMIN_PASSWORD, admin=True)
        identity = await _login(client, "admin", ADMIN_PASSWORD)
        missing = uuid4()

        response = await client.get(f"/api/groups/{missing}/members", headers=_bearer(identity))
        assert response.status_code == 404

        response = await client.post(
            f"/api/groups/{missing}/members",
            json={"user_id": str(uuid4()), "group_id": str(missing)},
            headers=_bearer(identity),
        )
        assert response.status_code == 404

        response = await client.post(
            f"/api/users/{uuid4()}/group-memberships/{missing}", headers=_bearer(identity)
        )
        assert response.status_code == 404


async def test_record_routes_serve_natively_with_wire_parity(tmp_path: Path) -> None:
    """On a native-store backend, record routes serve without Python and match it.

    The listing, count, and single-record routes answer through the native filter
    subset, their gate resolves the user natively, and every payload must equal what
    the Python query layer would have produced. A construct outside the subset still
    answers correctly through the delegated operation.
    """
    from ceres.particle import Particle

    async with _serve(database_path=tmp_path / "records.sqlite") as (engine, client):
        await _create_user(engine, "admin", ADMIN_PASSWORD, admin=True)
        identity = await _login(client, "admin", ADMIN_PASSWORD)

        for index in range(4):
            await engine.database.particles.create(
                Particle.Create(
                    address=Address("@sensor.temp" if index % 2 == 0 else "@motor"),
                    type="sample" if index % 2 == 0 else "sweep",
                    data={"index": index},
                )
            )

        # The gate itself runs natively, and anonymous callers still refuse.
        assert (await client.get("/api/particles")).status_code == 401

        listing = await client.get(
            "/api/particles?type=sample&order=timestamp:desc", headers=_bearer(identity)
        )
        assert listing.status_code == 200
        query = engine.__manager__(Particle).where(
            validate(Particle.Filter, {"type": "sample", "order": "timestamp:desc"})
        )
        expected = [json.loads(to_json(entity)) for entity in await query]
        assert listing.json() == expected
        assert len(expected) == 2

        count = await client.get("/api/particles/count?type=sweep", headers=_bearer(identity))
        assert count.status_code == 200
        assert count.json() == 2

        single = await client.get(f"/api/particles/{expected[0]['id']}", headers=_bearer(identity))
        assert single.status_code == 200
        assert single.json() == expected[0]

        from uuid import uuid4

        missing = await client.get(f"/api/particles/{uuid4()}", headers=_bearer(identity))
        assert missing.status_code == 404

        sampled = await client.get("/api/particles?subsample_every=1h", headers=_bearer(identity))
        assert sampled.status_code == 200
        operation = await client.get(
            "/api/particles", params={"where": "type starts-with sa"}, headers=_bearer(identity)
        )
        assert operation.status_code == 200
        assert operation.json() == [
            json.loads(to_json(entity))
            for entity in await engine.__manager__(Particle).where({"type": {"starts-with": "sa"}})
        ]

        # A limit beyond the route's cap is the operation's validation error.
        over = await client.get("/api/particles?limit=999999", headers=_bearer(identity))
        assert over.status_code == 422

        # An invalid filter value delegates so the canonical Pydantic envelope serves,
        # with its per-field problems.
        invalid = await client.get("/api/particles?type=1&limit=-2", headers=_bearer(identity))
        assert invalid.status_code == 422
        body = invalid.json()
        assert body["type"] == "validation-failed-error"
        assert any(problem["location"] == ["limit"] for problem in body["problems"])

        unknown = await client.get("/api/particles?nope=1", headers=_bearer(identity))
        assert unknown.status_code == 422
        assert unknown.json()["problems"][0]["type"] == "extra_forbidden"


async def test_a_file_output_serves_the_file_with_its_headers(tmp_path: Path) -> None:
    """A procedure answering with a file streams it, described rather than serialized."""
    _media["path"] = tmp_path / "report.csv"
    _media["path"].write_bytes(b"name,value\nalpha,1\n")

    async with _serve(media=True) as (_, client):
        response = await client.get("/api/components/@media/queries/download/call")

        assert response.status_code == 200
        assert response.content == b"name,value\nalpha,1\n"
        assert response.headers["content-type"] == "text/csv"
        assert response.headers["content-length"] == "19"
        assert response.headers["content-disposition"] == 'attachment; filename="export.csv"'
        assert await _exited("download")
        assert await _ended("download") == ["procedure-completed"]


async def test_a_missing_file_refuses_rather_than_truncating() -> None:
    """The file is stat'd before the response starts so its absence is a plain failure."""
    _media["path"] = Path("/nonexistent/report.csv")

    async with _serve(media=True) as (_, client):
        response = await client.get("/api/components/@media/queries/download/call")

        assert response.status_code == 500
        assert response.json()["__error__"] is True


async def test_a_streaming_output_serves_its_chunks() -> None:
    """A procedure answering with a stream has its chunks pulled across as raw bytes."""
    async with _serve(media=True) as (_, client):
        response = await client.get("/api/components/@media/queries/rows/call")

        assert response.status_code == 200
        assert response.content == b"a,b\n0,0\n1,2\n2,4\n"
        assert response.headers["content-type"] == "text/csv"
        assert response.headers["content-disposition"] == 'attachment; filename="rows.csv"'
        assert "content-length" not in response.headers
        assert await _exited("rows")
        assert await _ended("rows") == ["procedure-completed"]


async def test_a_client_leaving_mid_stream_closes_the_producer_then_runs_the_exit_hook() -> None:
    """Releasing the body closes the stream so a download abandoned partway cleans up too."""
    async with _serve(media=True) as (_, client):
        async with client.stream("GET", "/api/components/@media/queries/endless/call") as response:
            assert response.status_code == 200
            chunks = response.aiter_bytes()
            assert len(await anext(chunks)) > 0

        assert await _exited("endless")
        assert _media["exited"][-2:] == ["endless producer", "endless"]
        assert await _ended("endless") == ["procedure-cancelled"]


async def test_a_client_leaving_mid_call_cancels_the_call() -> None:
    """A call whose client disconnects ends as cancelled rather than running to its end."""
    import asyncio

    async with _serve(media=True) as (_, client):
        call = asyncio.create_task(client.get("/api/components/@media/queries/hold/call"))
        await asyncio.wait_for(_media["holding"].wait(), 5)
        call.cancel()

        assert await _ended("hold") == ["procedure-cancelled"]


async def test_a_stream_failing_mid_body_ends_its_call_with_the_exception() -> None:
    """The body is cut short, and the procedure call reports the stream's exception."""
    async with _serve(media=True) as (_, client):
        try:
            async with client.stream("GET", "/api/components/@media/queries/broken/call") as body:
                async for _ in body.aiter_bytes():
                    pass
        except httpx.HTTPError:
            pass

        assert await _exited("broken")
        assert await _ended("broken") == ["procedure-exception"]


_OFFER = "\r\n".join(
    [
        "v=0",
        "o=- 1 2 IN IP4 127.0.0.1",
        "s=-",
        "t=0 0",
        "a=group:BUNDLE 0",
        "a=fingerprint:sha-256 " + ":".join(["AB"] * 32),
        "m=video 9 UDP/TLS/RTP/SAVPF 96",
        "c=IN IP4 0.0.0.0",
        "a=mid:0",
        "a=ice-ufrag:abcd",
        "a=ice-pwd:abcdabcdabcdabcdabcdabcd",
        "a=setup:actpass",
        "a=recvonly",
        "a=rtcp-mux",
        "a=rtpmap:96 H264/90000",
        "a=fmtp:96 level-asymmetry-allowed=1;packetization-mode=1;profile-level-id=42e01f",
        "",
    ]
)
"""A browser's offer to receive one H.264 video track."""


async def _offer(client: httpx.AsyncClient, procedure: str) -> httpx.Response:
    return await client.post(
        f"/api/components/@media/procedures/{procedure}/whep",
        content=_OFFER,
        headers={"Content-Type": "application/sdp"},
    )


async def test_a_live_output_answers_a_webrtc_offer_until_deleted() -> None:
    """The procedure's source plays over WebRTC, and its call ends with the session."""
    async with rtsp_server() as url, _serve(media=True) as (_, client):
        _media["video"] = url
        response = await _offer(client, "video")

        assert response.status_code == 201, response.text
        assert response.headers["content-type"] == "application/sdp"
        assert response.text.startswith("v=0")
        assert "video" not in [name for name, _ in _media.get("ended", [])]
        session = response.headers["location"]
        assert (await client.delete(session)).status_code == 200
        assert await _ended("video") == ["procedure-cancelled"]
        assert (await client.delete(session)).status_code == 404


class _Log:
    """A log that keeps every line written to it, with the level it was written at."""

    def __init__(self) -> None:
        self.lines: list[tuple[str, str]] = []

    def debug(self, message: str) -> None:
        self.lines.append(("debug", message))

    def info(self, message: str) -> None:
        self.lines.append(("info", message))

    def warning(self, message: str) -> None:
        self.lines.append(("warning", message))

    def error(self, message: str) -> None:
        self.lines.append(("error", message))


async def test_a_webrtc_session_writes_to_the_engine_log() -> None:
    """The WebRTC server's own log lines reach the log the listener serves with."""
    import asyncio

    log = _Log()
    async with rtsp_server() as url, _serve(media=True, log=log) as (_, client):
        _media["video"] = url
        response = await _offer(client, "video")
        assert response.status_code == 201, response.text
        assert (await client.delete(response.headers["location"])).status_code == 200

        async with asyncio.timeout(3):
            while not any("browser lost" in message for _, message in log.lines):
                await asyncio.sleep(0.02)

    assert all(message.startswith("WebRTC") for _, message in log.lines), log.lines
    assert all(level != "debug" for level, _ in log.lines), log.lines


async def test_an_output_without_a_live_source_is_not_live() -> None:
    """A stream that reads no live source refuses WebRTC, its call ended and exit hook run."""
    async with _serve(media=True) as (_, client):
        response = await _offer(client, "rows")

        assert response.status_code == 409
        assert response.json()["reason"] == "not-live"
        assert await _exited("rows")
        assert await _ended("rows") == ["procedure-cancelled"]


async def test_config_routes_gate_by_admin_and_scrub_credentials() -> None:
    async with _serve() as (engine, client):
        assert (await client.get("/api/config")).status_code == 401
        assert (await client.get("/api/config/console")).status_code == 200

        await _create_user(engine, "viewer", VIEWER_PASSWORD)
        viewer_identity = await _login(client, "viewer", VIEWER_PASSWORD)
        response = await client.get("/api/config", headers=_bearer(viewer_identity))
        assert response.status_code == 403
        assert response.json()["type"] == "not-permitted-error"

        await _create_user(engine, "admin", ADMIN_PASSWORD, admin=True)
        identity = await _login(client, "admin", ADMIN_PASSWORD)
        response = await client.get("/api/config", headers=_bearer(identity))
        assert response.status_code == 200
        assert "secret" not in response.text


async def test_record_listings_match_the_pydantic_wire_format() -> None:
    async with _serve() as (engine, client):
        await _create_user(engine, "admin", ADMIN_PASSWORD, admin=True)
        identity = await _login(client, "admin", ADMIN_PASSWORD)

        particle = await engine.database.particles.create(
            Particle.Create(address=Address("@sensor.temp"), type="sample", data={"a": 1})
        )

        response = await client.get("/api/particles", headers=_bearer(identity))
        assert response.status_code == 200
        assert response.json() == [json.loads(to_json(particle))]

        response = await client.get("/api/particles?limit=999999", headers=_bearer(identity))
        assert response.status_code == 422
        assert response.json()["type"] == "validation-failed-error"


async def test_validation_failures_use_the_problem_envelope() -> None:
    async with _serve() as (engine, client):
        await _create_user(engine, "admin", ADMIN_PASSWORD, admin=True)
        identity = await _login(client, "admin", ADMIN_PASSWORD)

        response = await client.get("/api/particles?limit=abc", headers=_bearer(identity))
        assert response.status_code == 422
        body = response.json()
        assert body["__error__"] is True
        assert body["type"] == "validation-failed-error"
        assert body["problems"]


async def test_the_cli_app_requires_its_token_and_bypasses_permissions() -> None:
    """The CLI control app takes its raw token, grants unrestricted access, and carries no
    console.
    """
    async with _serve(cli_token="cli-test-token") as (_, client):
        assert (await client.get("/api/config")).status_code == 401
        assert (
            await client.get("/api/config", headers={"Authorization": "wrong"})
        ).status_code == 401

        response = await client.get("/api/config", headers={"Authorization": "cli-test-token"})
        assert response.status_code == 200

        response = await client.get("/favicon.ico", headers={"Authorization": "cli-test-token"})
        assert response.status_code == 404


async def test_missing_users_under_unrestricted_yield_the_http_error_envelope() -> None:
    """Routes that require a concrete user answer with the bare HTTP envelope when the
    actor is unrestricted but anonymous, a second error shape ports must reproduce.
    """
    async with _serve(authentication=False) as (_, client):
        response = await client.post(
            "/api/auth/change-password",
            json={"old_password": "a", "new_password": "long enough password"},
        )
        assert response.status_code == 401
        body = response.json()
        assert body["__error__"] is True
        assert body["type"] == "http-error"


async def test_setting_a_password_ends_every_older_session() -> None:
    async with _serve() as (engine, client):
        user = await _create_user(engine, "viewer", VIEWER_PASSWORD)
        other_session = await _login(client, "viewer", VIEWER_PASSWORD)

        response = await client.post(
            "/api/auth/change-password",
            json={"old_password": VIEWER_PASSWORD, "new_password": "a newer password"},
            headers=_bearer(other_session),
        )
        assert response.status_code == 200
        identity = response.json()
        assert identity["user"]["username"] == "viewer"

        async def status(session: dict[str, Any]) -> tuple[int, int]:
            me = await client.get("/api/auth/me", headers=_bearer(session))
            particles = await client.get("/api/particles", headers=_bearer(session))
            return me.status_code, particles.status_code

        assert await status(other_session) == (401, 401)
        assert await status(identity) == (200, 200)

        await engine.database.users.where(User.id == user.id).update(
            {"password": "set by an administrator"}
        )
        assert await status(identity) == (401, 401)


async def test_large_responses_compress() -> None:
    """A response over the minimum size negotiates one of the offered codecs."""
    async with _serve() as (engine, client):
        await _create_user(engine, "admin", ADMIN_PASSWORD, admin=True)
        identity = await _login(client, "admin", ADMIN_PASSWORD)

        address = Address("@sensor.temp")
        for index in range(50):
            await engine.database.particles.create(
                Particle.Create(address=address, type="sample", data={"index": index})
            )

        response = await client.get(
            "/api/particles",
            headers={**_bearer(identity), "Accept-Encoding": "gzip, br, zstd"},
        )
        assert response.status_code == 200
        assert response.headers.get("content-encoding") in {"gzip", "br", "zstd"}


async def test_favicons_serve_on_the_web_app() -> None:
    async with _serve() as (_, client):
        for suffix, media_type in (
            ("ico", "image/x-icon"),
            ("png", "image/png"),
            ("svg", "image/svg+xml"),
        ):
            response = await client.get(f"/favicon.{suffix}")
            assert response.status_code == 200
            assert response.headers["content-type"].startswith(media_type)


async def test_unknown_console_paths_fall_back_to_the_index() -> None:
    """The console mount serves `index.html` for any unmatched path, which lets
    the single-page app own its routes.
    """
    async with _serve() as (_, client):
        index = await client.get("/")
        assert index.status_code == 200

        fallback = await client.get("/some/console/route")
        assert fallback.status_code == 200
        assert fallback.content == index.content


class _Archive(Component):
    """A component exporting its messages to one CSV file an hour, for the exporter routes."""

    output: Bound[Mount] = Mount.Field(...)


def _archive(root: Path) -> _Archive:
    config = validate(
        ComponentConfig,
        {
            "name": "archive",
            "class": _Archive,
            "arguments": {"output": "."},
            "exporters": [
                {"name": "messages", "exports": "message", "format": "csv", "period": "hour"}
            ],
        },
    )
    return _Archive(output=Mount(root), __with_name__="archive", __with_config__=config)  # type: ignore[reportCallIssue]


async def _store_message(archive: _Archive) -> None:
    await archive.system.messages._insert(
        Message(
            id=uuid4(),
            address=Address("@archive"),
            timestamp=datetime(2026, 1, 1, 0, 30, tzinfo=UTC),
            direction=MessageDirection.RECEIVE,
            data=b"abc",
        )
    )


async def test_an_export_run_starts_and_reports_over_http(tmp_path: Path) -> None:
    archive = _archive(tmp_path)
    async with _serve(authentication=False, components=[archive]) as (_, client):
        await _store_message(archive)
        listed = (await client.get("/api/components/@archive/exporters")).json()
        assert [exporter["name"] for exporter in listed] == ["messages"]

        runs = "/api/components/@archive/exporters/messages/runs"
        started = await client.post(
            runs, json={"after": "2026-01-01T00:00:00Z", "before": "2026-01-01T01:00:00Z"}
        )
        assert started.status_code == 200
        ended: list[dict[str, Any]] = []

        async def run_ended() -> bool:
            ended[:] = [
                run
                for run in (await client.get(runs)).json()
                if run["id"] == started.json()["id"] and run["state"] != "running"
            ]
            return bool(ended)

        await wait_for_condition("the export run to end", run_ended, 5)

        assert (ended[0]["state"], ended[0]["files"]) == ("completed", ["messages_20260101T00.csv"])
        assert (tmp_path / "messages_20260101T00.csv").read_text().count("abc") == 1

        hour = {"after": "2026-01-01T00:00:00Z", "before": "2026-01-01T01:00:00Z"}
        planned = await client.post(runs, json={**hour, "dry_run": True})
        # The oldest stored record falls after the file's start, so the file may hold older ones.
        assert [(file["action"], file["reason"]) for file in planned.json()["files"]] == [
            ("keep", "history")
        ]
        refused = await client.post(runs, json={**hour, "on_conflict": "error"})
        assert refused.status_code == 422
        assert "messages_20260101T00.csv" in refused.text


async def test_loaded_records_export_through_the_pending_route(tmp_path: Path) -> None:
    archive = _archive(tmp_path)
    async with _serve(authentication=False, components=[archive]) as (_, client):
        await _store_message(archive)
        response = await client.post(
            "/api/exports/pending",
            json={
                "entries": [
                    {
                        "kind": "message",
                        "address": "@archive",
                        "first": "2026-01-01T00:30:00Z",
                        "last": "2026-01-01T00:30:00Z",
                    }
                ]
            },
        )
        assert response.status_code == 200

        exported = tmp_path / "messages_20260101T00.csv"
        await wait_for_condition("the loaded hour to export", exported.exists, 5)


async def test_the_pending_exports_route_takes_an_admin() -> None:
    async with _serve() as (engine, client):
        await _create_user(engine, "viewer", VIEWER_PASSWORD)
        identity = await _login(client, "viewer", VIEWER_PASSWORD)

        response = await client.post(
            "/api/exports/pending", json={"entries": []}, headers=_bearer(identity)
        )

        assert response.status_code == 403
