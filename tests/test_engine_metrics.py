import platform
import sys
from collections.abc import AsyncIterator, Awaitable
from contextlib import asynccontextmanager
from datetime import UTC, datetime
from typing import TYPE_CHECKING, Any

import pytest

from ceres import Engine
from ceres.__internal__.core import EngineMetricsSampler
from ceres.address import Address
from ceres.component import Component, action
from ceres.engine import ComponentMetricsReading, ComponentRunKind, ComponentRuns
from ceres.error import ProcedureInternalError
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
        assert snapshot.python.startswith(f"{sys.implementation.name}-{platform.python_version()}")
        assert snapshot.started is not None
        assert snapshot.metrics is not None
        assert snapshot.metrics.process.memory > 0
        assert history.live[-1].timestamp >= snapshot.metrics.timestamp


async def _any_stored(engine: Engine) -> bool:
    return len(await _stored(engine)) > 0


def _measured(engine: Engine) -> bool:
    return engine.snapshot().metrics is not None


class _Device(Component):
    @action
    async def poke(self, fail: bool) -> None:
        if fail:
            raise RuntimeError("The poke fails on request.")


async def test_a_component_s_calls_are_counted_live_and_stored(tmp_path: Path) -> None:
    async with _running(tmp_path) as engine:
        device = _Device(__with_name__="device")
        engine.attach(device)
        await device.system.call("poke", {"fail": False})
        with pytest.raises(ProcedureInternalError):
            await device.system.call("poke", {"fail": True})

        async def calls(source: str) -> list[ComponentRuns]:
            if source == "live":
                readings = (await engine.component_metrics(Address("@device"))).live
            else:
                stored = await EngineMetricsSampler.component_stored(
                    engine.database._store(), "@device", datetime.fromtimestamp(0, UTC)
                )
                readings = [ComponentMetricsReading(**reading) for reading in stored]

            return [runs for reading in readings for runs in reading.runs]

        await wait_for_condition("the calls are measured", lambda: _has(calls("live")), 10)
        await wait_for_condition("the calls are stored", lambda: _has(calls("stored")), 10)
        stored = await calls("stored")

        assert {(runs.kind, runs.name) for runs in stored} == {(ComponentRunKind.PROCEDURE, "poke")}
        assert sum(runs.count for runs in stored) == 2
        assert sum(runs.failures for runs in stored) == 1
        assert all(0 <= runs.longest <= runs.seconds for runs in stored)


async def _has(runs: Awaitable[list[ComponentRuns]]) -> bool:
    return len(await runs) > 0
