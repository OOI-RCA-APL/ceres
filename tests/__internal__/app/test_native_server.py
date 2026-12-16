"""End-to-end tests of the native server bridge.

The native server binds a real TCP port on the shared tokio runtime and reaches the
engine back through a host object's coroutines, so these tests cover the whole crossing,
Python to Rust to Python and back, including token parity between the two JWT
implementations.
"""

import asyncio
import json
import socket
from typing import TYPE_CHECKING, Any

import httpx
import pytest

from ceres import Engine
from ceres.__internal__.core import NativeServer
from ceres.config import Config
from ceres.data import to_json, validate
from ceres.user import User

if TYPE_CHECKING:
    from pathlib import Path
    from uuid import UUID

SECRET = "an-adequately-long-test-signing-secret"
PASSWORD = "pw12345"


class EngineHost:
    """The engine as the native server's host, answering with result envelopes."""

    def __init__(self, engine: Engine) -> None:
        self._engine = engine

    def _record(self, user: User | None) -> str:
        if user is None:
            return json.dumps({"ok": None})

        payload = json.loads(to_json(user))
        payload.pop("password", None)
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

    async def user(self, id: UUID) -> str:
        return self._record(await self._engine.users.get(id))

    async def verify_login(self, username: str, password: str) -> str:
        user = await self._engine.users.where(User.username == username).first()
        if user is None or not await self._engine.verify_password(password, user.password):
            return json.dumps({"ok": None})

        return self._record(user)

    async def change_password(self, id: UUID, old_password: str, new_password: str) -> str:
        return json.dumps({"ok": None})


async def _build_engine() -> tuple[Engine, User]:
    engine = Engine()
    await engine.database.migrate()
    await engine.load(
        validate(
            Config,
            {
                "components": [],
                "server": {
                    "http": {"port": 0},
                    "authentication": {"secret": SECRET},
                },
            },
        ),
        checks=(),
    )
    user = await engine.database.users.create(
        User.Create(username="admin", email="a@test.com", password=PASSWORD, admin=True)
    )
    return engine, user


def _build_console(tmp_path: Path) -> Path:
    (tmp_path / "index.html").write_text("<html>native</html>")
    for suffix in ("ico", "png", "svg"):
        (tmp_path / f"favicon.{suffix}").write_bytes(b"icon")

    return tmp_path


async def test_the_native_server_serves_the_engine_over_tcp(tmp_path: Path) -> None:
    engine, user = await _build_engine()
    console = _build_console(tmp_path)

    server = NativeServer.web(
        EngineHost(engine),
        engine.config.server,
        console,
        console / "favicon.ico",
        console / "favicon.png",
        console / "favicon.svg",
        tls=False,
    )
    serving: asyncio.Future[Any] = asyncio.ensure_future(server.serve())
    base = f"http://127.0.0.1:{server.port}"

    try:
        async with httpx.AsyncClient() as client:
            response = await client.get(f"{base}/api/alive")
            assert response.status_code == 200

            response = await client.post(
                f"{base}/api/auth/login", json={"username": "admin", "password": PASSWORD}
            )
            assert response.status_code == 200
            identity = response.json()
            assert identity["user"]["id"] == str(user.id)
            assert "password" not in identity["user"]

            response = await client.get(
                f"{base}/api/auth/me",
                headers={"Authorization": f"Bearer {identity['token']}"},
            )
            assert response.status_code == 200
            assert response.json()["user"]["username"] == "admin"

            # The single-page console serves with the index fallback.
            response = await client.get(f"{base}/console/route")
            assert response.status_code == 200
            assert response.text == "<html>native</html>"
    finally:
        server.stop(0.2)
        await serving
        await engine.database.dispose()


def test_a_held_webrtc_port_refuses_the_server(tmp_path: Path) -> None:
    """A WebRTC port another socket holds fails the server, as a taken HTTP port does."""
    from ceres.config import ServerConfig

    console = _build_console(tmp_path)
    with socket.socket(socket.AF_INET, socket.SOCK_DGRAM) as held:
        held.bind(("127.0.0.1", 0))
        port = held.getsockname()[1]
        config = ServerConfig(bind="127.0.0.1", http={"port": 0}, webrtc={"port": port})
        with pytest.raises(ValueError, match=f"cannot bind UDP 127.0.0.1:{port} for WebRTC"):
            NativeServer.web(
                object(),
                config,
                console,
                console / "favicon.ico",
                console / "favicon.png",
                console / "favicon.svg",
                tls=False,
            )


async def test_the_redirect_server_points_at_the_https_server() -> None:
    from ceres.config import ServerConfig, ServerHTTPConfig

    # The redirect server never loads the certificate, so the default paths need not exist.
    config = ServerConfig(
        bind="127.0.0.1", https={"port": 8443}, http={"port": 0, "redirect": True}
    )
    assert config.http is not None
    assert config.http.redirect
    assert ServerConfig(https={}, http={"redirect": True}).http == ServerHTTPConfig(
        port=80, redirect=True
    )

    server = NativeServer.redirect(config, 8443)
    serving: asyncio.Future[Any] = asyncio.ensure_future(server.serve())
    base = f"http://127.0.0.1:{server.port}"

    try:
        async with httpx.AsyncClient() as client:
            response = await client.get(f"{base}/console/route?tab=1")
            assert response.status_code == 307
            assert response.headers["location"] == "https://127.0.0.1:8443/console/route?tab=1"
    finally:
        server.stop(0.2)
        await serving


async def test_tokens_verify_across_both_implementations(tmp_path: Path) -> None:
    """Tokens must cross between the two JWT implementations in both directions.

    The reference implementation mints a token the server has to accept, and a token the
    server minted has to decode there, so the claim names and encoding stay compatible.
    """
    from base64 import urlsafe_b64encode
    from datetime import UTC, datetime, timedelta
    from hashlib import sha256

    import jwt as pyjwt

    engine, user = await _build_engine()
    console = _build_console(tmp_path)
    # The `pwd` claim fingerprints the stored password hash so a password change ends the token.
    fingerprint = urlsafe_b64encode(sha256(str(user.password).encode()).digest()[:16])

    server = NativeServer.web(
        EngineHost(engine),
        engine.config.server,
        console,
        console / "favicon.ico",
        console / "favicon.png",
        console / "favicon.svg",
        tls=False,
    )
    serving: asyncio.Future[Any] = asyncio.ensure_future(server.serve())
    base = f"http://127.0.0.1:{server.port}"

    try:
        async with httpx.AsyncClient() as client:
            reference = pyjwt.encode(
                {
                    "sub": str(user.id),
                    "exp": datetime.now(UTC) + timedelta(minutes=30),
                    "pwd": fingerprint.decode().rstrip("="),
                },
                SECRET,
                "HS256",
            )
            response = await client.get(
                f"{base}/api/auth/me",
                headers={"Authorization": f"Bearer {reference}"},
            )
            assert response.status_code == 200
            assert response.json()["user"]["id"] == str(user.id)

            response = await client.post(
                f"{base}/api/auth/login", json={"username": "admin", "password": PASSWORD}
            )
            claims = pyjwt.decode(response.json()["token"], SECRET, ["HS256"])
            assert claims["sub"] == str(user.id)
    finally:
        server.stop(0.2)
        await serving
        await engine.database.dispose()
