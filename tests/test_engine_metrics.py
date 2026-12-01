from collections.abc import AsyncIterator
from contextlib import asynccontextmanager
from datetime import UTC, datetime
from typing import TYPE_CHECKING, Any

from ceres import Engine
from ceres.__internal__.core import EngineMetricsSampler
from ceres.version import __version__
from tests.testing import wait_for_condition

if TYPE_CHECKING:
    from pathlib import Path


@asynccontextmanager
async def _running(directory: Path) -> AsyncIterator[Engine]:
    path = directory / "ceres.yaml"
    path.write_text(
        "components: []\n"
        f"database:\n  type: sqlite\n  path: {directory / 'records.sqlite'}\n"
        "engine:\n  metrics: {every: 100ms, stored-every: 1s, keep: 1h}\n"
    )
    engine = Engine()
    await engine.load(path, checks=())
    engine.start()
    try:
        await wait_for_condition("the engine starts", engine._started.is_set, 30)
        yield engine
    finally:
        await engine.stop()


async def _stored(engine: Engine) -> list[dict[str, Any]]:
    return await EngineMetricsSampler.stored(
        engine.database._store(), datetime.fromtimestamp(0, UTC)
    )


async def test_a_running_engine_stores_its_metrics(tmp_path: Path) -> None:
    async with _running(tmp_path) as engine:
        await wait_for_condition("a summary is stored", lambda: _any_stored(engine), 10)
        [summary, *_] = await _stored(engine)
        assert summary["measurements"] >= 1
        assert summary["database_size"] > 0
        assert summary["disks"]


async def test_the_snapshot_and_history_carry_the_newest_metrics(tmp_path: Path) -> None:
    async with _running(tmp_path) as engine:
        await wait_for_condition("a measurement is taken", lambda: _measured(engine), 10)
        snapshot = engine.snapshot()
        history = await engine.metrics()

        assert snapshot.version == __version__
        assert snapshot.started is not None
        assert snapshot.metrics is not None
        assert snapshot.metrics.process.memory > 0
        assert history.live[-1].timestamp >= snapshot.metrics.timestamp


async def _any_stored(engine: Engine) -> bool:
    return len(await _stored(engine)) > 0


def _measured(engine: Engine) -> bool:
    return engine.snapshot().metrics is not None
