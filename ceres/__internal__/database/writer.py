from asyncio import Event as AsyncEvent
from collections import defaultdict, deque
from collections.abc import Callable, Iterable, Mapping, Sequence
from dataclasses import dataclass, field
from datetime import datetime
from time import monotonic
from typing import TYPE_CHECKING
from uuid import UUID

from ceres.__internal__.utilities.collections import group_by

if TYPE_CHECKING:
    from pathlib import Path

    from ceres.__internal__.core import RecordBacklog, RecordBacklogStatus, RecordTable
    from ceres.address import Address
    from ceres.database import Database
    from ceres.entity import Entity, EntityType


type FlushKey = tuple[datetime, UUID]
"""A record's place in key order, its timestamp and then its ID."""


type FlushSummary = Mapping[tuple[EntityType, Address], Sequence[FlushKey]]
"""The keys one successful flush wrote, by record kind and address, in flush order.

Keys rather than a range, since one record far from the rest would stretch a range over
every record stored between them.
"""

type FlushSubscriber = Callable[[FlushSummary], None]
"""A callback that hears each successful flush, called before the flush returns."""


def write_failures() -> tuple[type[BaseException], ...]:
    """What a flush can fail with, and therefore what it puts its entities back for.

    A flush that raises anything here still has entities nobody has written so they go
    back on the queue and go out with the next one. Anything outside this set is not a
    write that failed, and letting it through unhandled is how it stays visible.

    Every wording the store recognizes translates into one of the first four, and a
    wording it does not recognize stays a plain `ValueError`, which is why that type is
    listed too. A write conflict under Turso's MVCC journaling ("Write-write conflict")
    is that case, and it makes a concurrent transaction safe to ask for.

    Imported lazily and built once because `ceres.error` is not a cheap import and a
    flush is a hot path.
    """
    global _WRITE_FAILURES

    if _WRITE_FAILURES is None:
        from ceres.error import (
            AlreadyExistsError,
            DatabaseUnexpectedError,
            DatabaseUnreachableError,
            IntegrityError,
        )

        _WRITE_FAILURES = (
            AlreadyExistsError,
            DatabaseUnexpectedError,
            DatabaseUnreachableError,
            IntegrityError,
            ValueError,
        )

    return _WRITE_FAILURES


_WRITE_FAILURES: tuple[type[BaseException], ...] | None = None
"""Cached by `write_failures`, which fills it."""


@dataclass(slots=True)
class Flush:
    """Represent a single flush operation containing entities to write and a completion signal."""

    entities: list[Entity]
    """The entities to write in this flush."""

    event: AsyncEvent = field(default_factory=AsyncEvent)
    """Event that is set when this flush completes, allowing waiters to proceed."""


@dataclass(slots=True, frozen=True)
class BacklogSettings:
    """How much a writer's backlog holds in memory, and where it spools the rest."""

    memory: int
    """Encoded bytes held in memory before records spill to `directory`."""

    limit: int
    """Encoded bytes held in memory when the spool fails, past which records drop."""

    directory: Path | None
    """The spool directory, `None` to hold everything in memory."""


@dataclass(slots=True, frozen=True)
class WriteFailed:
    """The database stopped being writable."""

    error: BaseException


@dataclass(slots=True, frozen=True)
class WriteRecovered:
    """The database is writable again after refusing writes."""

    held: int
    """Records the backlog still holds."""


@dataclass(slots=True, frozen=True)
class BacklogDropped:
    """Records dropped to keep the backlog's memory under its limit."""

    dropped: Sequence[tuple[str, int]]
    """Counts by class name."""


@dataclass(slots=True, frozen=True)
class SpoolFailed:
    """The spool could not take records, which stay in memory."""

    error: str


@dataclass(slots=True, frozen=True)
class SpoolSkipped:
    """A spool file that could not be read, skipped and left on disk."""

    path: Path
    error: str


type WriterReport = WriteFailed | WriteRecovered | BacklogDropped | SpoolFailed | SpoolSkipped
"""Something a writer tells its node, which logs it."""

_RETRY_FIRST = 1.0
"""Seconds before the first retry of a backlog write the database refused."""

_RETRY_MOST = 60.0
"""The longest wait between retries, which double from `_RETRY_FIRST`."""


class Writer:
    """Buffer entity writes and flush them to the database in ordered batches.

    A flush the database refuses moves its records into the backlog, as does every flush while
    the backlog holds records, so records reach the database in arrival order. The backlog
    drains one chunk at a time, backing off while the database keeps refusing. A writer without
    backlog settings puts a refused flush back in its buffer instead.
    """

    __slots__ = (
        "_database",
        "_buffer",
        "_flushes",
        "_settled",
        "_subscribers",
        "_settings",
        "_report",
        "_backlog",
        "_failing",
        "_retry_delay",
        "_retry_at",
    )

    def __init__(
        self,
        database: Callable[[], Database],
        /,
        settings: Callable[[], BacklogSettings | None] = lambda: None,
        report: Callable[[WriterReport], None] = lambda report: None,
    ) -> None:
        """Initialize the writer.

        Args:
            database: A callable that returns the `Database` instance to write to.
            settings: A callable that returns the backlog's settings, or `None` for no backlog.
            report: Called with each failure, recovery and loss the writer sees.
        """
        self._database = database
        self._buffer: list[Entity] = []
        self._flushes: deque[Flush] = deque()
        self._settled = AsyncEvent()
        self._settled.set()
        self._subscribers: list[FlushSubscriber] = []
        self._settings = settings
        self._report = report
        self._backlog: RecordBacklog | None = None
        self._failing = False
        self._retry_delay = _RETRY_FIRST
        self._retry_at = 0.0

    @property
    def empty(self) -> bool:
        """Return True if there are no buffered entities and no pending flush operations."""
        return not self._buffer and not any(flush.entities for flush in self._flushes)

    @property
    def size(self) -> int:
        """Return the total number of entities across the buffer and all pending flushes."""
        return len(self._buffer) + sum(len(flush.entities) for flush in self._flushes)

    @property
    def flushing(self) -> bool:
        """Return True if there are any flush operations in progress."""
        return len(self._flushes) > 0

    @property
    def settled(self) -> bool:
        """Return True if the writer has no buffered entities and no pending flushes."""
        return self._settled.is_set()

    def add(self, entity: Entity) -> None:
        """Add an entity to the write buffer.

        Args:
            entity: The entity to buffer for the next flush.
        """
        # Add the record to the flush buffer and clear the flushed event.
        self._buffer.append(entity)
        self._settled.clear()

    def subscribe(self, subscriber: FlushSubscriber, /) -> Callable[[], None]:
        """Call `subscriber` with a summary of the records each successful flush writes.

        Records a failed flush puts back reach subscribers with the flush that writes them.
        The subscriber runs on the flush's own path, so it must not block.

        Args:
            subscriber: The callback to call.

        Returns:
            A function that unsubscribes it.
        """
        self._subscribers.append(subscriber)

        def unsubscribe() -> None:
            if subscriber in self._subscribers:
                self._subscribers.remove(subscriber)

        return unsubscribe

    async def flush(self) -> None:
        """Flush buffered entities to the database.

        Move the current buffer into a flush queue entry and write it once any earlier flush
        completes. A refused write, and every flush while the backlog holds records, goes into
        the backlog instead.
        """
        # Get the previous flush object if there is one.
        previous = self._flushes[-1] if self._flushes else None

        # If there's no records in the buffer, wait for the latest flush to complete.
        if not self._buffer:
            if previous:
                await previous.event.wait()

            # Otherwise return, there's nothing to wait for.
            return

        # Register the flush request.
        flush = Flush(entities=self._buffer)
        # Clear the buffer.
        self._buffer = []
        self._flushes.append(flush)

        try:
            # Wait for the previous flush to complete.
            if previous:
                await previous.event.wait()

            backlog = self._open_backlog()
            if backlog is not None and not backlog.empty:
                self._defer(flush.entities)
                return

            try:
                database = self._database()
                if not await self._write_natively(database, flush.entities):
                    await self._write_entities(database, flush.entities)
            except write_failures() as error:
                self._fail(error)
                self._defer(flush.entities)
            else:
                self._recover()
                self._notify(self._summary(flush.entities))
        finally:
            # Notify the flush attempt is over.
            flush.event.set()
            # Remove it from the queue.
            self._flushes.popleft()
            # If there are records no records remaining in the buffer and no pending flushes, set
            # the "flushed" event.
            if not self._buffer and not self._flushes:
                self._settled.set()

    async def drain(self) -> None:
        """Write the backlog's oldest records once a retry is due.

        A refused write doubles the wait before the next, from one second up to a minute.
        """
        backlog = self._open_backlog()
        if backlog is None or backlog.empty or monotonic() < self._retry_at:
            return

        try:
            database = self._database()
            await database.ready()
            written = await backlog.drain(database._record_writer())
        except (*write_failures(), OSError) as error:
            self._fail(error)
            self._retry_at = monotonic() + self._retry_delay
            self._retry_delay = min(self._retry_delay * 2, _RETRY_MOST)
        else:
            self._recover()
            if written:
                self._notify(self._written_summary(written))
        finally:
            for path, error in backlog.take_skipped():
                self._report(SpoolSkipped(path, error))

    def persist(self) -> None:
        """Move what the backlog holds in memory to its spool, for a later process to write."""
        if self._backlog is None:
            return

        try:
            self._backlog.persist()
        except OSError as error:
            self._report(SpoolFailed(str(error)))

    @property
    def backlog(self) -> RecordBacklogStatus | None:
        """The backlog's size, `None` for a writer without one or before it opens."""
        return self._backlog.status if self._backlog is not None else None

    def _open_backlog(self) -> RecordBacklog | None:
        """Open the backlog on first use, which reads the spool an earlier process left, and
        keep its limits current with the settings."""
        settings = self._settings()
        if settings is None:
            return None

        if self._backlog is None:
            from ceres.__internal__.core import RecordBacklog

            try:
                self._backlog = RecordBacklog(settings.memory, settings.limit, settings.directory)
            except OSError as error:
                # An unreadable spool directory leaves the backlog in memory.
                self._report(SpoolFailed(str(error)))
                self._backlog = RecordBacklog(settings.memory, settings.limit)
        else:
            self._backlog.set_limits(settings.memory, settings.limit)

        return self._backlog

    def _defer(self, entities: list[Entity]) -> None:
        """Hold refused entities in the backlog, or in the buffer for what it cannot hold."""
        backlog = self._open_backlog()
        groups, others = self._partition(entities)
        if backlog is None:
            others = entities
        elif groups:
            outcome = backlog.push(list(groups.items()))
            if outcome.spool_error is not None:
                self._report(SpoolFailed(outcome.spool_error))
            if outcome.dropped:
                self._report(BacklogDropped(outcome.dropped))

        if others:
            # The next flush writes these first, ahead of what arrived after them.
            following = self._flushes[1].entities if len(self._flushes) > 1 else self._buffer
            following[0:0] = others
            self._settled.clear()

    def _fail(self, error: BaseException) -> None:
        if not self._failing:
            self._failing = True
            self._report(WriteFailed(error))

    def _recover(self) -> None:
        self._retry_delay = _RETRY_FIRST
        self._retry_at = 0.0
        if self._failing:
            self._failing = False
            status = self.backlog
            self._report(WriteRecovered(status.records if status is not None else 0))

    async def settle(self) -> None:
        """Wait until all buffered and in-flight entities have been flushed.

        Return immediately if the writer is already settled.
        """
        if self.settled:
            return

        await self._settled.wait()

    def _notify(self, summary: FlushSummary) -> None:
        """Tell each subscriber which records a write just stored."""
        if not self._subscribers or not summary:
            return

        from ceres.logs import get_logger

        for subscriber in tuple(self._subscribers):
            try:
                subscriber(summary)
            except Exception:
                get_logger("ceres.database").exception("A flush subscriber failed.")

    def _summary(self, entities: Iterable[Entity]) -> FlushSummary:
        """Summarize the records among written entities, for subscribers."""
        if not self._subscribers:
            return {}

        from ceres.__internal__.record import BaseRecord
        from ceres.alert import Alert
        from ceres.entity import EntityType
        from ceres.logs import LogEntry
        from ceres.message import Message
        from ceres.particle import Particle

        kinds: dict[type, EntityType] = {
            Message: EntityType.MESSAGE,
            Particle: EntityType.PARTICLE,
            Alert: EntityType.ALERT,
            LogEntry: EntityType.LOG_ENTRY,
        }

        summary: defaultdict[tuple[EntityType, Address], list[FlushKey]] = defaultdict(list)
        for record in entities:
            if not isinstance(record, BaseRecord):
                continue

            # The class hierarchy rather than the exact type, since particles subclass `Particle`.
            kind = next((kinds[cls] for cls in type(record).__mro__ if cls in kinds), None)
            if kind is not None:
                summary[kind, record.address].append((record.timestamp, record.id))

        return summary

    def _written_summary(
        self, written: Iterable[tuple[RecordTable, str, datetime, UUID]]
    ) -> FlushSummary:
        """Summarize the records a backlog drain wrote, for subscribers."""
        if not self._subscribers:
            return {}

        from ceres.__internal__.core import RecordTable
        from ceres.address import Address
        from ceres.entity import EntityType

        kinds = {
            RecordTable.MESSAGES: EntityType.MESSAGE,
            RecordTable.PARTICLES: EntityType.PARTICLE,
            RecordTable.ALERTS: EntityType.ALERT,
            RecordTable.LOGS: EntityType.LOG_ENTRY,
        }

        summary: defaultdict[tuple[EntityType, Address], list[FlushKey]] = defaultdict(list)
        for table, address, timestamp, id in written:
            summary[kinds[table], Address(address)].append((timestamp, id))

        return summary

    @staticmethod
    def _partition(
        entities: Iterable[Entity],
    ) -> tuple[dict[RecordTable, list[Entity]], list[Entity]]:
        """Split entities into the groups the native record writer takes and the rest.

        The native writer takes the exact record types, except a particle with a typed payload,
        which serializes through Pydantic and so only through the query layer.
        """
        from ceres.__internal__.core import RecordTable
        from ceres.alert import Alert
        from ceres.logs import LogEntry
        from ceres.message import Message
        from ceres.particle import Particle, ParticleData

        tables: dict[type, RecordTable] = {
            Message: RecordTable.MESSAGES,
            Particle: RecordTable.PARTICLES,
            Alert: RecordTable.ALERTS,
            LogEntry: RecordTable.LOGS,
        }

        groups: defaultdict[RecordTable, list[Entity]] = defaultdict(list)
        others: list[Entity] = []
        for entity in entities:
            table = tables.get(type(entity))
            if table is None or (
                isinstance(entity, Particle) and isinstance(entity.data, ParticleData)
            ):
                others.append(entity)
            else:
                groups[table].append(entity)

        return groups, others

    async def _write_natively(self, database: Database, entities: list[Entity]) -> bool:
        """Write a whole flush through the native engine, or report that it cannot.

        A flush is atomic so it only goes native when every entity in it is one the native
        engine holds. Anything else sends the entire flush down the query layer path instead.
        A native execution failure raises because the parity suites hold the two engines to
        identical semantics and a silent fallback would hide exactly the drift they exist to
        catch.
        """
        groups, others = self._partition(entities)
        if others:
            return False

        # A flush can precede every query, and an unmigrated database has no tables or file.
        await database.ready()
        await database._record_writer().write(list(groups.items()))
        return True

    async def _write_entities(self, database: Database, entities: Iterable[Entity]) -> None:
        """Upsert every entity in a flush, grouped so each type writes together.

        This serves the entities the record writer does not hold, a typed particle payload
        or a non-record type reaching the buffer. Each write is an upsert on the row's own
        primary key so a flush that fails part way and comes back rewrites what it already
        wrote rather than colliding with it.

        Args:
            database: The database the entities belong to.
            entities: The entities to write.
        """
        for cls, group in group_by(entities, type):
            manager = cls.Manager(database)
            for entity in group:
                await manager._insert(entity, upsert=True)
