import logging
from collections.abc import Iterator
from contextlib import contextmanager
from contextvars import ContextVar
from typing import (
    TYPE_CHECKING,
    ClassVar,
    Final,
    Unpack,
    override,
)

from ceres.__internal__.entity import (
    BaseEntityManager,
    BaseEntityQuery,
    ConcreteEntity,
    EntityNaming,
    EntityOutputChannel,
    EntityQuery,
)
from ceres.__internal__.manager import BaseNodeManager
from ceres.__internal__.models.logs import (
    LogEntryCreate,
    LogEntryField,
    LogEntryFilter,
    LogEntryFilterArgs,
    LogEntryOrder,
    LogEntryUpdate,
)
from ceres.__internal__.record import BaseRecord
from ceres.data import to_json
from ceres.level import Level

if TYPE_CHECKING:
    from uuid import UUID

    from ceres.__internal__.protocols import DatabaseSource, NodeSource
    from ceres.address import Address
    from ceres.condition import ConditionInput

__all__ = [
    "LogEntry",
    "LogEntryField",
    "LogEntryOrder",
    "LogEntryFilterArgs",
    "LogEntryFilter",
    "LogEntryCreate",
    "LogEntryUpdate",
    "LogManager",
    "BoundLogManager",
]


def __create_default_formatter() -> logging.Formatter:
    return logging.Formatter(
        "[%(asctime)s.%(msecs)03d] [%(levelname)s] [%(name)s] %(message)s",
        datefmt="%Y-%m-%d %H:%M:%S",
    )


DEFAULT_FORMATTER: Final = __create_default_formatter()
"""Shared `logging.Formatter` applied to loggers returned from `get_logger()`."""


def __create_default_handler() -> logging.Handler:
    from rich.logging import RichHandler

    handler = RichHandler(
        show_level=False,
        show_path=False,
        show_time=False,
    )
    handler.setFormatter(DEFAULT_FORMATTER)
    return handler


DEFAULT_HANDLER: Final = __create_default_handler()
"""Shared rich-backed `logging.Handler` attached to loggers returned from `get_logger()`."""


__loggers: Final[dict[str, logging.Logger]] = {}


def get_logger(name: str) -> logging.Logger:
    """Return the cached logger for `name`, creating and configuring it if needed.

    The returned logger is configured with `DEFAULT_HANDLER`, set to debug level, and has
    propagation disabled so its records do not climb to the root logger.

    Args:
        name: Non-empty string identifying the logger.

    Returns:
        The cached `logging.Logger` instance associated with `name`.

    Raises:
        ValueError: If `name` is not a non-empty string.
    """
    if not isinstance(name, str) or not name:
        raise ValueError("Logger name must be a non-empty string, and cannot be `None`.")

    logger = __loggers.get(name)
    if logger is None:
        logger = logging.getLogger(name)
        logger = __loggers.setdefault(name, logger)
        logger.setLevel(logging.DEBUG)
        logger.propagate = False

    if DEFAULT_HANDLER not in logger.handlers:
        logger.addHandler(DEFAULT_HANDLER)

    return logger


if TYPE_CHECKING:
    from ceres.alert import Alert
    from ceres.event import Event
    from ceres.message import Message
    from ceres.particle import Particle


class _BaseLogEntryQuery(
    BaseEntityQuery[
        "LogEntry",
        LogEntryFilter,
        LogEntryUpdate,
        "LogEntryQuery",
    ]
):
    __slots__ = ()

    @override
    def _get_query_class(self) -> type[LogEntryQuery]:
        return LogEntryQuery

    @override
    def where(  # type: ignore
        self,
        *conditions: ConditionInput[LogEntry] | LogEntryFilter,
        **kwargs: Unpack[LogEntryFilterArgs],
    ) -> LogEntryQuery:
        return super().where(*conditions, **kwargs)


class LogEntryQuery(
    EntityQuery[
        "LogEntry",
        LogEntryFilter,
        LogEntryUpdate,
    ],
    _BaseLogEntryQuery,
):
    """Query builder for `LogEntry` records."""

    __slots__ = ()


class LogManager(
    BaseEntityManager[
        "LogEntry",
        LogEntryCreate,
        LogEntryUpdate,
        LogEntryFilter,
        LogEntryFilterArgs,
    ],
    _BaseLogEntryQuery,
):
    """Database-bound manager for `LogEntry` records."""

    __slots__ = ()

    def __init__(self, source: DatabaseSource, /) -> None:
        super().__init__(source, LogEntry)

    async def get(self, id: UUID, /) -> LogEntry | None:
        """Fetch a single log entry by its identifier.

        Args:
            id: UUID of the log entry to fetch.

        Returns:
            The matching log entry, or `None` if no entry with that id exists.
        """
        return await self.where(LogEntry.id == id).first()


class LogCapture:
    """Log entries written inside `capture_logs`, kept up to a limit and counted by level."""

    __slots__ = ("counts", "entries", "limit", "truncated")

    def __init__(self, limit: int) -> None:
        self.limit = limit
        self.entries: list[LogEntry] = []
        self.counts: dict[Level, int] = {}
        self.truncated = False

    def add(self, entry: LogEntry) -> None:
        """Count an entry, and keep it while fewer than `limit` are kept."""
        self.counts[entry.level] = self.counts.get(entry.level, 0) + 1
        if len(self.entries) < self.limit:
            self.entries.append(entry)
        else:
            self.truncated = True


_capture: ContextVar[LogCapture | None] = ContextVar("ceres_log_capture", default=None)


@contextmanager
def capture_logs(limit: int = 100) -> Iterator[LogCapture]:
    """Capture the log entries the current task writes instead of storing and emitting them.

    The capture reaches the tasks and `spawn` threads the block starts, and no other task, so
    logging elsewhere goes on as usual.

    Args:
        limit: Most entries the capture keeps. It counts every entry by level.
    """
    capture = LogCapture(limit)
    token = _capture.set(capture)
    try:
        yield capture
    finally:
        _capture.reset(token)


class BoundLogManager(LogManager, BaseNodeManager):
    """Component-bound log manager that exposes the live log stream and emit helpers.

    Use `emit()` (or the level-named shortcuts like `info()` and `error()`) to write a log entry
    from a component or engine. Each entry is stored, forwarded to the Python logger for stderr
    output, and broadcast as a `LogEvent`, subject to the node's logging config.
    """

    __slots__ = ()

    def __init__(self, source: NodeSource, /) -> None:
        super().__init__(source)

    @property
    def stream(self) -> LogEntryOutputChannel:
        """Return an output channel that yields log entries from `LogEvent` events."""
        from ceres.event import LogEvent

        return LogEntryOutputChannel(
            self.__node__.events.stream.every(LogEvent)
            .map(lambda event: event.entry)
            .keep(lambda entry: self._get_resolved_filter().matches(entry))
        )

    def write(self, entry: LogEntry, /) -> None:
        """Dispatch a pre-built log entry through the configured output, storage, and event stream.

        The entry is forwarded to the Python logger when its level meets the `output` threshold,
        stored when its level meets the `store` threshold, and always emitted as a `LogEvent`.
        Inside `capture_logs` the capture takes the entry instead, and none of that happens.

        Args:
            entry: Pre-constructed log entry to dispatch.
        """
        from ceres.event import LogEvent

        capture = _capture.get()
        if capture is not None:
            capture.add(entry)
            return

        config = self.__node__.get_resolved_logging_config()

        if config is not None:
            # If the log entry's level reaches the `output` threshold, write to the Python logger,
            # and subsequently stderr. The `output` threshold is `Level.INFO` by default.
            if entry.level >= config.output:
                logger = get_logger(str(self.__node__.address))
                logger.log(entry.level.to_int(), entry.content)

            # If the log entry's level reaches the `store` threshold, write the log entry to the
            # project database. The `store` threshold is `Level.DEBUG` by default, meaning all log
            # entries are persisted.
            if entry.level >= config.store:
                self.__node__.store(entry)

        # Log events are always emitted.
        self.__node__.events.emit(LogEvent, entry=entry)

    def emit(
        self,
        level: Level,
        content: object,
        address: Address | None = None,
        /,
        **kwargs: object,
    ) -> LogEntry:
        """Construct a log entry and dispatch it through `write()`.

        Non-string `content` values are coerced with `str()`. When `kwargs` are provided, the
        content is formatted with them via `str.format()`.

        Args:
            level: Severity level of the entry.
            content: Message body, formatted with `kwargs` when any are provided.
            address: Source address for the entry, defaults to the bound node's address.
            **kwargs: Format arguments substituted into `content`.

        Returns:
            The constructed and dispatched `LogEntry` instance.
        """
        if not isinstance(content, str):
            content = str(content)

        if kwargs:
            content = content.format(**kwargs)

        entry = LogEntry(
            address=address or self.__node__.address,
            level=level,
            content=content,
        )

        self.write(entry)
        return entry

    def debug(
        self,
        content: object,
        address: Address | None = None,
        /,
        **kwargs: object,
    ) -> LogEntry:
        """Emit a log entry at `Level.DEBUG`. See `emit()` for details."""
        return self.emit(Level.DEBUG, content, address, **kwargs)

    def info(
        self,
        content: object,
        address: Address | None = None,
        /,
        **kwargs: object,
    ) -> LogEntry:
        """Emit a log entry at `Level.INFO`. See `emit()` for details."""
        return self.emit(Level.INFO, content, address, **kwargs)

    def warning(
        self,
        content: object,
        address: Address | None = None,
        /,
        **kwargs: object,
    ) -> LogEntry:
        """Emit a log entry at `Level.WARNING`. See `emit()` for details."""
        return self.emit(Level.WARNING, content, address, **kwargs)

    def error(
        self,
        content: object,
        address: Address | None = None,
        /,
        **kwargs: object,
    ) -> LogEntry:
        """Emit a log entry at `Level.ERROR`. See `emit()` for details."""
        return self.emit(Level.ERROR, content, address, **kwargs)

    def critical(
        self,
        content: object,
        address: Address | None = None,
        /,
        **kwargs: object,
    ) -> LogEntry:
        """Emit a log entry at `Level.CRITICAL`. See `emit()` for details."""
        return self.emit(Level.CRITICAL, content, address, **kwargs)

    def event(self, event: Event, level: Level | None = None, /) -> None:
        """Log an `Event` as a formatted `[event]` entry, defaulting to the event's own level."""
        if level is None:
            level = event.level

        self.emit(level, "[event] {data}", event.address, data=to_json(event))

    def message(self, message: Message, level: Level | None = None, /) -> None:
        """Log a `Message` as a formatted `[message]` entry, defaulting to `Level.INFO`."""
        if level is None:
            level = Level.INFO

        self.emit(level, "[message] {data}", message.address, data=to_json(message))

    def particle(self, particle: Particle, level: Level | None = None, /) -> None:
        """Log a `Particle` as a formatted `[particle]` entry, defaulting to `Level.INFO`."""
        if level is None:
            level = Level.INFO

        self.emit(level, "[particle] {data}", particle.address, data=to_json(particle))

    def alert(self, alert: Alert, level: Level | None = None, /) -> None:
        """Log an `Alert` as a formatted `[alert]` entry, defaulting to the alert's own level."""
        if level is None:
            level = alert.level

        self.emit(level, "[alert] {data}", alert.address, data=to_json(alert))


class LogEntryOutputChannel(
    EntityOutputChannel[
        "LogEntry",
        LogEntryFilter,
        LogEntryFilterArgs,
    ]
):
    """Output channel for streaming `LogEntry` instances with filtering helpers."""

    __slots__ = ()

    @override
    def _get_filter_class(self) -> type[LogEntryFilter]:
        return LogEntryFilter

    @override
    def _get_entity_class(self) -> type[LogEntry]:
        return LogEntry

    @override
    def where(  # type: ignore
        self,
        *conditions: ConditionInput[LogEntry] | LogEntryFilter,
        **kwargs: Unpack[LogEntryFilterArgs],
    ) -> LogEntryOutputChannel:
        """Return a new channel that only yields log entries matching the given filter.

        Args:
            *conditions: Conditions in any form `.where(...)` takes, all of which hold.
            **kwargs: Additional filter fields forwarded to `LogEntryFilter`.

        Returns:
            A filtered `LogEntryOutputChannel`.
        """
        return super().where(*conditions, **kwargs)


class LogEntry(
    BaseRecord,
    LogEntryCreate,
    ConcreteEntity,
    slots=True,
):
    """Text-content log line emitted by a component or engine and persisted as a record.

    Log entries are the primary human-readable trail of activity in the system. Each entry
    carries a severity `level` and rendered `content`, and is produced via `BoundLogManager`
    on a running node.
    """

    Manager = LogManager
    BoundManager = BoundLogManager
    Create = LogEntryCreate
    Update = LogEntryUpdate
    Filter = LogEntryFilter
    FilterArgs = LogEntryFilterArgs
    Field = LogEntryField
    Order = LogEntryOrder
    Level = Level

    __entity_naming__: ClassVar[EntityNaming] = EntityNaming(
        singular="log entry",
        plural="log entries",
        container="logs",
    )
