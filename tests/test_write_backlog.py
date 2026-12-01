import sqlite3
from collections.abc import AsyncIterator
from contextlib import asynccontextmanager
from typing import TYPE_CHECKING

from ceres import Engine
from ceres.address import Address
from ceres.database import Database
from ceres.error import DatabaseUnreachableError
from ceres.level import Level
from ceres.logs import LogEntry
from tests.testing import wait_for_condition

if TYPE_CHECKING:
    from pathlib import Path

    import pytest

CONTENT = "held"


def _project(directory: Path, memory: str) -> Path:
    path = directory / "ceres.yaml"
    path.write_text(
        "components: []\n"
        f"database:\n  type: sqlite\n  path: {directory / 'records.sqlite'}\n"
        f"  backlog: {{memory: {memory}}}\n"
    )
    return path


@asynccontextmanager
async def _running(path: Path) -> AsyncIterator[Engine]:
    engine = Engine()
    await engine.load(path, checks=())
    engine.start()
    try:
        await wait_for_condition("the engine starts", engine._started.is_set, 30)
        yield engine
    finally:
        await engine.stop()


def _down(monkeypatch: pytest.MonkeyPatch) -> None:
    async def unreachable(self: Database) -> None:
        raise DatabaseUnreachableError(reason="down")

    monkeypatch.setattr(Database, "ready", unreachable)


def _stored(directory: Path) -> int:
    with sqlite3.connect(directory / "records.sqlite") as connection:
        return connection.execute(
            "SELECT count(*) FROM logs WHERE content = ?", [CONTENT]
        ).fetchone()[0]


def _store(engine: Engine, count: int) -> None:
    for _ in range(count):
        engine.store(LogEntry(address=Address("@archive"), level=Level.INFO, content=CONTENT))


async def test_records_stored_while_the_database_is_down_reach_it_later(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    async with _running(_project(tmp_path, "64MiB")) as engine:
        _down(monkeypatch)
        _store(engine, 5)
        await engine.flush()
        backlog = engine._Node__writer.backlog  # type: ignore[attr-defined]
        assert backlog is not None and backlog.records >= 5

        monkeypatch.undo()
        await wait_for_condition("the records are written", lambda: _stored(tmp_path) == 5, 10)


async def test_spooled_records_are_written_by_the_next_run(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    path = _project(tmp_path, "0")
    spool = tmp_path / ".ceres" / "backlog"
    async with _running(path) as engine:
        _down(monkeypatch)
        _store(engine, 5)
        await engine.flush()

    assert any(spool.iterdir())
    monkeypatch.undo()
    async with _running(path):
        await wait_for_condition("the records are written", lambda: _stored(tmp_path) == 5, 10)
        await wait_for_condition("the spool empties", lambda: not any(spool.iterdir()), 10)
