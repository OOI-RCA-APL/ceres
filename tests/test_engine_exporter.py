from collections.abc import AsyncIterator
from contextlib import asynccontextmanager
from typing import TYPE_CHECKING

import pytest

from ceres import Engine
from ceres.__internal__.app.handlers.exporters import (
    ExportRunRequest,
    get_component_exporters,
    start_exporter_run,
)
from ceres.__internal__.app.shared import Actor
from ceres.address import Address
from ceres.config import Config
from ceres.data import validate
from ceres.error import NotPermittedError
from ceres.level import Level
from ceres.logs import LogEntry
from ceres.user import User
from tests.testing import wait_for_condition

if TYPE_CHECKING:
    from pathlib import Path

PROJECT = """
database: {type: sqlite, path: %s}
server: {files: {mounts: {archive: archive}}}
exporters:
  - name: kept
    exports: log-entry
    format: jsonl
    mount: archive
    period: day
    where: {content: kept}
"""


@asynccontextmanager
async def _running(directory: Path) -> AsyncIterator[Engine]:
    path = directory / "ceres.yaml"
    path.write_text(PROJECT % (directory / "records.sqlite"))
    engine = Engine()
    await engine.load(path, checks=())
    engine.start()
    try:
        await wait_for_condition("the engine starts", engine._started.is_set, 30)
        yield engine
    finally:
        await engine.stop()


def _written(directory: Path) -> str:
    return "".join(file.read_text() for file in (directory / "archive").rglob("*.jsonl"))


async def test_an_engine_exporter_writes_every_address_into_a_server_mount(
    tmp_path: Path,
) -> None:
    async with _running(tmp_path) as engine:
        for address in ("@a", "@b.c"):
            engine.store(LogEntry(address=Address(address), level=Level.INFO, content="kept"))

        engine.store(LogEntry(address=Address("@a"), level=Level.INFO, content="left"))

        await wait_for_condition(
            "both kept entries are written",
            lambda: _written(tmp_path).count('"kept"') == 2,
            30,
        )
        assert '"left"' not in _written(tmp_path)


async def test_anyone_signed_in_sees_the_engine_exporters_and_only_administrators_run_them(
    tmp_path: Path,
) -> None:
    async with _running(tmp_path) as engine:
        user = await engine.database.users.create(
            User.Create(username="viewer", email="viewer@test.com", password="x", admin=False)
        )
        actor = Actor(user=user, unrestricted=False)

        exporters = await get_component_exporters(engine, actor, Address("@"))

        assert [exporter.name for exporter in exporters] == ["kept"]
        request = validate(ExportRunRequest, {"after": "2026-01-01T00:00:00Z"})
        with pytest.raises(NotPermittedError):
            await start_exporter_run(engine, actor, Address("@"), "kept", request)


@pytest.mark.parametrize(
    ("mounts", "refusal"),
    [
        ({}, "which `server.files.mounts` does not list"),
        ({"archive": {"path": "archive", "access": "view"}}, "which is read-only"),
    ],
)
def test_an_engine_exporter_writes_into_a_writable_server_mount(mounts: dict, refusal: str) -> None:
    exporter = {"name": "a", "exports": "log-entry", "format": "jsonl", "mount": "archive"}
    with pytest.raises(ValueError, match=refusal):
        validate(
            Config,
            {"server": {"files": {"mounts": mounts}}, "exporters": [{**exporter, "period": "day"}]},
        )
