from asyncio import CancelledError
from threading import Lock
from time import perf_counter
from typing import TYPE_CHECKING

from ceres.__internal__.manager import BaseNodeManager
from ceres.__internal__.scheduling import add_schedule, create_scheduler
from ceres.concurrency import sleep
from ceres.config import JobConfig  # noqa: TC001 (APScheduler reads `_run_job` annotations)
from ceres.error import trace
from ceres.event import (
    JobAddedEvent,
    JobCancelledEvent,
    JobCompletedEvent,
    JobEndedEvent,
    JobExceptionEvent,
    JobRemovedEvent,
    JobRetryEvent,
    JobRetryPendingEvent,
    JobStartedEvent,
)

if TYPE_CHECKING:
    from datetime import datetime

    from apscheduler.job import Job as InternalJob

    from ceres.__internal__.protocols import NodeSource
    from ceres.component import ComponentSystem

__all__ = [
    "JobManager",
]


class JobManager(BaseNodeManager):
    """Scheduler that runs a component's or the engine's jobs, each calling a procedure.

    A job calls a procedure of its own component, or of the component it names, on its
    schedule. The manager emits `JobAddedEvent`, `JobRemovedEvent`, `JobStartedEvent`, and
    related events from its own node as jobs are registered, run, retried, or cancelled.
    """

    __slots__ = (
        "_scheduler",
        "_jobs",
        "_lock",
    )

    def __init__(self, source: NodeSource, /) -> None:
        super().__init__(source)
        self._scheduler = create_scheduler()
        self._jobs: dict[str, JobConfig] = {}
        self._lock = Lock()

    @property
    def count(self) -> int:
        """Number of jobs currently registered with the manager."""
        return len(self._jobs)

    async def __run__(self) -> None:
        try:
            with self._lock:
                self._sync_jobs()
            self._scheduler.start()
            await sleep(...)
        finally:
            if self._scheduler.running:
                self._scheduler.shutdown()

            with self._lock:
                self._scheduler.remove_all_jobs()
                self._scheduler = create_scheduler()

    def add(self, job: JobConfig) -> None:
        """Register a job to be executed according to its defined schedule.

        A job calling its own component is checked against that component's procedures now.
        One naming another component is checked when it runs, since that component may be
        created after the job.

        Args:
            job: Configuration describing the procedure to call, schedule, and retry policy.

        Raises:
            ValueError: If the job calls its own component and it has no such procedure, or
                if an engine job names no component.
        """
        if job.component is None:
            target = self._own_component()
            if target is None:
                raise ValueError(f"engine job {job.name!r} needs the `component` it calls")

            if job.call not in target.get_procedure_bindings():
                registered = list(target.get_procedure_bindings())
                raise ValueError(
                    f"procedure {job.call!r} does not exist on {type(target.component)}, "
                    f"registered procedures: {registered!r}"
                )

        with self._lock:
            self._jobs[job.name] = job
            self.__node__.events.emit(JobAddedEvent, job=job.name)
            self._sync_jobs()

    def get(self, name: str) -> JobConfig | None:
        """Return the registered job with the given name, or `None` if no match exists."""
        return self._jobs.get(name)

    def get_all(self) -> list[JobConfig]:
        """Return all currently registered jobs."""
        return list(self._jobs.values())

    def get_next_fire_time(self, name: str) -> datetime | None:
        """Return when the named job is next expected to run.

        Returns:
            The next scheduled fire time, or `None` if the job is unknown or the scheduler is
            not running.
        """
        if not self._scheduler.running:
            return None

        with self._lock:
            internal: InternalJob | None = self._scheduler.get_job(name)

        if internal is None:
            return None

        return internal.next_run_time

    def remove(self, name: str) -> JobConfig | None:
        """Unregister the job with the given name.

        Args:
            name: Name of the job to remove.

        Returns:
            The removed `JobConfig`, or `None` if no job with that name was registered.
        """
        from apscheduler.jobstores.base import JobLookupError

        with self._lock:
            try:
                self._scheduler.remove_job(name)
            except JobLookupError:
                pass

            job = self._jobs.pop(name, None)

        if job is not None:
            self.__node__.events.emit(JobRemovedEvent, job=job.name)

        return job

    def clear(self) -> None:
        """Unregister every job and drop all entries from the underlying scheduler."""
        with self._lock:
            self._jobs.clear()
            for job in self._scheduler.get_jobs():
                job: InternalJob = job
                self._scheduler.remove_job(job.id)

    def _own_component(self) -> ComponentSystem | None:
        from ceres.component import ComponentSystem

        node = self.__node__
        return node if isinstance(node, ComponentSystem) else None

    def _target(self, job: JobConfig) -> ComponentSystem:
        """The component system `job` calls, resolved as it runs."""
        if job.component is None:
            target = self._own_component()
            if target is None:
                raise LookupError(f"engine job {job.name!r} needs the `component` it calls")

            return target

        node = self.__node__
        address = job.component.as_absolute(node.address)
        engine = node.engine
        component = None if engine is None else engine.get_component(address)
        if component is None:
            raise LookupError(f"job {job.name!r} calls {address}, where no component is")

        return component.system

    def _sync_jobs(self) -> None:
        grace = self.__node__.get_resolved_grace()
        for name, job in self._jobs.items():
            if self._scheduler.get_job(name) is None:
                add_schedule(
                    self._scheduler,
                    name,
                    job.schedule,
                    self._run_job,
                    [job],
                    job.grace if job.grace is not None else grace,
                )

    async def _run_job(self, job: JobConfig) -> None:
        events = self.__node__.events
        events.emit(JobStartedEvent, job=job.name)
        retry = 0
        started = perf_counter()
        failed = False

        try:
            while True:
                try:
                    await self._target(job).call(job.call, job.arguments)
                    events.emit(JobCompletedEvent, job=job.name)
                    failed = False
                    break
                except CancelledError:
                    events.emit(JobCancelledEvent, job=job.name)
                    raise
                except Exception as exception:
                    failed = True
                    events.emit(JobExceptionEvent, job=job.name, exception=trace(exception))
                    if retry >= job.retries:
                        break

                    events.emit(JobRetryPendingEvent, job=job.name, delay=job.retry_delay)
                    retry += 1
                    await sleep(job.retry_delay)
                    events.emit(JobRetryEvent, job=job.name)
        except CancelledError:
            # A cancelled run ends with the engine or the job, so it counts as no run.
            raise
        else:
            # Run metrics are a component's, and the engine keeps none for its own jobs.
            owner = self._own_component()
            if owner is not None:
                owner.metrics.job_ran(job.name, perf_counter() - started, failed)
        finally:
            events.emit(JobEndedEvent, job=job.name)
