from asyncio import CancelledError
from threading import Lock
from typing import TYPE_CHECKING, Any, cast

from ceres.__internal__.manager import BaseNodeManager
from ceres.__internal__.scheduling import add_schedule, create_scheduler
from ceres.concurrency import sleep
from ceres.config import PrunerConfig  # noqa: TC001 (APScheduler reads `__run` annotations)
from ceres.entity import EntityType
from ceres.error import trace
from ceres.event import (
    PruneCancelledEvent,
    PruneCompletedEvent,
    PruneEndedEvent,
    PruneExceptionEvent,
    PrunerAddedEvent,
    PrunerRemovedEvent,
    PruneStartedEvent,
)

if TYPE_CHECKING:
    from apscheduler.job import Job as InternalJob

    from ceres.__internal__.protocols import NodeSource


class PrunerManager(BaseNodeManager):
    """Manager that schedules and runs the `PrunerConfig` jobs of a component or the engine.

    Each pruner deletes entries of a configured entity type that match its `where`, on a
    schedule. A component's pruners default to its own records, and the engine's to every
    record. Lifecycle events (`PrunerAddedEvent`, `PruneStartedEvent`, `PruneCompletedEvent`,
    `PruneCancelledEvent`, `PruneExceptionEvent`, `PruneEndedEvent`, `PrunerRemovedEvent`) are
    emitted from the owning node so listeners can track progress.
    """

    __slots__ = (
        "__scheduler",
        "__pruners",
        "__lock",
    )

    def __init__(self, source: NodeSource, /) -> None:
        super().__init__(source)
        self.__scheduler = create_scheduler()
        self.__pruners: dict[str, PrunerConfig] = {}
        self.__lock = Lock()

    @property
    def count(self) -> int:
        """Number of registered pruners."""
        return len(self.__pruners)

    async def __run__(self) -> None:
        try:
            with self.__lock:
                self.__sync_pruners()
            self.__scheduler.start()
            await sleep(...)
        finally:
            if self.__scheduler.running:
                self.__scheduler.shutdown()

            with self.__lock:
                self.__scheduler.remove_all_jobs()
                self.__scheduler = create_scheduler()

    def add(self, pruner: PrunerConfig) -> None:
        """Register a pruner to be executed according to its defined schedule.

        Registration is idempotent by `pruner.name`, re-adding a pruner under the same name
        replaces the stored configuration and emits a fresh `PrunerAddedEvent`.

        Args:
            pruner: Configuration describing what to prune and when.
        """
        with self.__lock:
            self.__pruners[pruner.name] = pruner
            self.__node__.events.emit(PrunerAddedEvent, pruner=pruner.name)
            self.__sync_pruners()

    def get(self, name: str) -> PrunerConfig | None:
        """Return the registered pruner with the given name, or `None` if not registered.

        Args:
            name: Name of the pruner to look up.

        Returns:
            The matching `PrunerConfig`, or `None` if no pruner is registered under `name`.
        """
        return self.__pruners.get(name)

    def get_all(self) -> list[PrunerConfig]:
        """Return a list of all currently registered pruners."""
        return list(self.__pruners.values())

    def remove(self, name: str) -> PrunerConfig | None:
        """Unregister a pruner and cancel its scheduled job.

        Args:
            name: Name of the pruner to remove.

        Returns:
            The removed `PrunerConfig`, or `None` if no pruner was registered under `name`.
        """
        from apscheduler.jobstores.base import JobLookupError

        with self.__lock:
            try:
                self.__scheduler.remove_job(name)
            except JobLookupError:
                pass

            pruner = self.__pruners.pop(name, None)

        if pruner is not None:
            self.__node__.events.emit(PrunerRemovedEvent, pruner=pruner.name)

        return pruner

    def clear(self) -> None:
        """Unregister every pruner and cancel all scheduled jobs."""
        with self.__lock:
            self.__pruners.clear()
            for job in self.__scheduler.get_jobs():
                job: InternalJob = job
                self.__scheduler.remove_job(job.id)

    def __sync_pruners(self) -> None:
        grace = self.__node__.get_resolved_grace()
        for name, pruner in self.__pruners.items():
            if self.__scheduler.get_job(name) is None:
                add_schedule(
                    self.__scheduler,
                    name,
                    pruner.schedule,
                    self.__run,
                    [pruner],
                    pruner.grace if pruner.grace is not None else grace,
                )

    async def __run(self, pruner: PrunerConfig) -> None:
        self.__node__.events.emit(PruneStartedEvent, pruner=pruner.name)

        match pruner.prunes:
            case EntityType.MESSAGE:
                manager = self.__node__.messages
            case EntityType.PARTICLE:
                manager = self.__node__.particles
            case EntityType.ALERT:
                manager = self.__node__.alerts
            case EntityType.LOG_ENTRY:
                manager = self.__node__.log

        try:
            deleted = await manager.where(cast("Any", pruner.filter)).delete()

            self.__node__.events.emit(
                PruneCompletedEvent,
                pruner=pruner.name,
                deleted=deleted,
            )
        except CancelledError:
            self.__node__.events.emit(PruneCancelledEvent, pruner=pruner.name)
            raise
        except Exception as exception:
            self.__node__.events.emit(
                PruneExceptionEvent,
                pruner=pruner.name,
                exception=trace(exception),
            )
        finally:
            self.__node__.events.emit(PruneEndedEvent, pruner=pruner.name)
