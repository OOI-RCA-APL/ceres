import time
from datetime import datetime, timedelta
from typing import override

from ceres import Component, Engine, sleep
from ceres.__internal__.scheduling import add_schedule, create_scheduler
from ceres.config import ComponentConfig, Config, SchedulingConfig
from ceres.schedule import Trigger
from ceres.timing import utc


class OnceTrigger(Trigger):
    __slots__ = ("at",)

    def __init__(self, at: datetime) -> None:
        self.at = at

    @override
    def get_next_fire_time(self, previous: datetime | None, now: datetime) -> datetime | None:
        return self.at if previous is None else None


class OnceSchedule:
    def __init__(self, at: datetime) -> None:
        self.at = at

    def create_trigger(self) -> Trigger:
        return OnceTrigger(self.at)


async def _runs_after_stall(grace: timedelta | None) -> int:
    """Count the runs of a schedule due in 50 ms after the event loop stalls for 1.5 s."""
    runs = 0

    async def run() -> None:
        nonlocal runs
        runs += 1

    scheduler = create_scheduler()
    schedule = OnceSchedule(utc() + timedelta(milliseconds=50))
    add_schedule(scheduler, "work", schedule, run, [], grace)  # type: ignore[arg-type]
    scheduler.start()
    try:
        time.sleep(1.5)
        await sleep(0.1)
        return runs
    finally:
        scheduler.shutdown(wait=False)


async def test_a_late_run_still_starts() -> None:
    assert await _runs_after_stall(None) == 1


async def test_a_run_later_than_its_grace_is_skipped() -> None:
    assert await _runs_after_stall(timedelta(seconds=1)) == 0


async def test_grace_comes_from_the_nearest_configured_container() -> None:
    engine = Engine()
    engine._config = Config(scheduling=SchedulingConfig(grace=timedelta(minutes=10)))
    await engine.database.migrate()
    rack = Component(__with_name__="rack", __with_config__=ComponentConfig(name="rack"))
    sensor = Component(
        __with_name__="sensor",
        __with_config__=ComponentConfig(
            name="sensor", scheduling=SchedulingConfig(grace=timedelta(seconds=5))
        ),
    )
    engine.attach(rack)
    rack.system.attach(sensor)

    assert rack.system.get_resolved_grace() == timedelta(minutes=10)
    assert sensor.system.get_resolved_grace() == timedelta(seconds=5)
    await engine.database.dispose()
