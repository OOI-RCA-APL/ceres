from datetime import UTC, datetime
from typing import TYPE_CHECKING, Any

from ceres import Engine
from ceres.__internal__.core import EngineMetricsSampler
from tests.testing import wait_for_condition

if TYPE_CHECKING:
    from pathlib import Path


def _project(directory: Path) -> Path:
    path = directory / "ceres.yaml"
    path.write_text(
        "components: []\n"
        f"database:\n  type: sqlite\n  path: {directory / 'records.sqlite'}\n"
        "engine:\n  metrics: {every: 100ms, stored-every: 1s, keep: 1h}\n"
    )
    return path


async def _stored(engine: Engine) -> list[dict[str, Any]]:
    return await EngineMetricsSampler.stored(
        engine.database._store(), datetime.fromtimestamp(0, UTC)
    )


async def test_a_running_engine_stores_its_metrics(tmp_path: Path) -> None:
    engine = Engine()
    await engine.load(_project(tmp_path), checks=())
    engine.start()
    try:
        await wait_for_condition("the engine stores its metrics", lambda: _any(engine), 10)
        [summary, *_] = await _stored(engine)
        assert summary["measurements"] >= 1
        assert summary["database_size"] > 0
        assert summary["disks"]
    finally:
        await engine.stop()


async def _any(engine: Engine) -> bool:
    return len(await _stored(engine)) > 0
