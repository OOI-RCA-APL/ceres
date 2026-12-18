"""The scheduler jobs, pruners and exporters share, with their handling of late runs."""

from collections.abc import Callable, Sequence
from datetime import UTC, datetime, timedelta
from functools import lru_cache
from math import ceil
from typing import TYPE_CHECKING, Any

if TYPE_CHECKING:
    from apscheduler.schedulers.base import BaseScheduler

    from ceres.schedule import ScheduleExpr, Trigger


def create_scheduler() -> BaseScheduler:
    """Return a UTC scheduler for one manager's schedules."""
    from apscheduler.schedulers.asyncio import AsyncIOScheduler

    return AsyncIOScheduler(timezone=UTC)


def add_schedule(
    scheduler: BaseScheduler,
    name: str,
    schedule: ScheduleExpr,
    run: Callable[..., Any],
    arguments: Sequence[Any],
    grace: timedelta | None,
) -> None:
    """Run `run(*arguments)` on `schedule` under the ID `name`.

    A late run still starts unless it is more than `grace` late. APScheduler's own default skips
    a run over a second late, which a busy event loop reaches easily. Runs missed together start
    once because a trigger answers the next time at or after now.
    """
    scheduler.add_job(
        run,
        args=list(arguments),
        trigger=_trigger_adapter_class()(schedule.create_trigger()),
        name=name,
        id=name,
        # APScheduler takes whole seconds only.
        misfire_grace_time=None if grace is None else max(1, ceil(grace.total_seconds())),
    )


@lru_cache(maxsize=1)
def _trigger_adapter_class():
    from apscheduler.triggers.base import BaseTrigger

    class TriggerAdapter(BaseTrigger):
        __slots__ = ("_inner",)

        def __init__(self, inner: Trigger) -> None:
            super().__init__()
            self._inner = inner

        def get_next_fire_time(  # type: ignore
            self,
            previous_fire_time: datetime | None,
            now: datetime,
        ) -> datetime | None:
            return self._inner.get_next_fire_time(previous_fire_time, now)

    return TriggerAdapter
