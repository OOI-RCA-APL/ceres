import builtins
from abc import abstractmethod
from collections.abc import Callable, Iterable, Mapping, Sequence
from datetime import UTC, datetime, timedelta
from pathlib import Path
from typing import (
    TYPE_CHECKING,
    Annotated,
    Any,
    Final,
    Literal,
    Self,
    TypeAlias,
    cast,
    override,
)

from pydantic import (
    ByteSize,
    ConfigDict,
    Discriminator,
    Field,
    ImportString,
    NonNegativeInt,
    PositiveInt,
    SecretStr,
    Tag,
    ValidationError,
    ValidationInfo,
    ValidatorFunctionWrapHandler,
    field_validator,
    model_validator,
)

from ceres.__internal__.core import Argon2HashingConfig as _CoreArgon2HashingConfig
from ceres.__internal__.core import BCryptHashingConfig as _CoreBCryptHashingConfig
from ceres.__internal__.core import ConsoleConfig as _CoreConsoleConfig
from ceres.__internal__.core import DatabaseBacklogConfig as _CoreDatabaseBacklogConfig
from ceres.__internal__.core import DatabaseConfigHooks as _CoreDatabaseConfigHooks
from ceres.__internal__.core import EmailConfig as _CoreEmailConfig
from ceres.__internal__.core import EngineConfig as _CoreEngineConfig
from ceres.__internal__.core import EngineMetricsConfig as _CoreEngineMetricsConfig
from ceres.__internal__.core import LoggingConfig as _CoreLoggingConfig
from ceres.__internal__.core import PostgresDatabaseConfig as _CorePostgresDatabaseConfig
from ceres.__internal__.core import SchedulingConfig as _CoreSchedulingConfig
from ceres.__internal__.core import ServerAuthenticationConfig as _CoreServerAuthenticationConfig
from ceres.__internal__.core import ServerCompressionConfig as _CoreServerCompressionConfig
from ceres.__internal__.core import ServerConfig as _CoreServerConfig
from ceres.__internal__.core import ServerCORSConfig as _CoreServerCORSConfig
from ceres.__internal__.core import ServerFilesConfig as _CoreServerFilesConfig
from ceres.__internal__.core import ServerHTTPConfig as _CoreServerHTTPConfig
from ceres.__internal__.core import ServerHTTPSConfig as _CoreServerHTTPSConfig
from ceres.__internal__.core import ServerWebRTCConfig as _CoreServerWebRTCConfig
from ceres.__internal__.core import ServiceConfig as _CoreServiceConfig
from ceres.__internal__.core import SQLiteDatabaseConfig as _CoreSQLiteDatabaseConfig
from ceres.__internal__.core import TursoDatabaseConfig as _CoreTursoDatabaseConfig
from ceres.__internal__.interop import RustConfigModel
from ceres.__internal__.utilities.collections import group_by, uniq
from ceres.__internal__.utilities.typing import as_component_system, as_engine
from ceres.address import Address, AddressSelector, DynamicAddress
from ceres.alert import AlertFilter
from ceres.condition import Condition
from ceres.constants import DEFAULT_BUFFER_DROP, DEFAULT_BUFFER_SIZE
from ceres.data import (
    DataObject,
    Name,
    NonBlankStr,
    OrderedStrEnum,
    PositiveTimeDelta,
    StrEnum,
    to_kwargs,
    validate,
)
from ceres.database import DatabaseType
from ceres.entity import EntityType
from ceres.error import (
    ComponentCombinedError,
    ComponentError,
    ComponentInitExceptionError,
    ComponentReferenceInvalidError,
    ComponentUnexpectedError,
    ComponentValidationError,
    ConfigCombinedError,
    ConfigError,
    ConfigInvalidSourceError,
    ConfigParseError,
    ConfigParseErrorLocation,
    ConfigReadError,
    ConfigValidationError,
    DatabaseError,
    DatabaseUnexpectedError,
    DatabaseUnreachableError,
    Error,
    ValidationProblem,
    trace,
)
from ceres.level import Level
from ceres.logs import LogEntryFilter
from ceres.message import MessageFilter
from ceres.particle import ParticleFilter
from ceres.paths import PathLayout, resolve_zone
from ceres.project import Project
from ceres.schedule import ScheduleExpr

if TYPE_CHECKING:
    import dataclasses

    from ceres.component import Component, ComponentSystem
    from ceres.connection import Connection, ConnectionField
    from ceres.engine import Engine
    from ceres.exporter import ExportPath, ExportSchema, ExportWriter
    from ceres.particle import Particle
    from ceres.reference import Reference
    from ceres.sieves import FunctionSieve, Sieve
else:
    Sieve = Any
    Component = Any
    Connection = Any
    ConnectionField = Any

__all__ = [
    "Config",
]


def _level_or_bool(value: bool | str) -> bool | Level:
    """Convert a native toggle value into its Python form."""
    if isinstance(value, bool):
        return value

    return Level(value)


class LoggingConfig(RustConfigModel, _CoreLoggingConfig):
    """Per-component or per-engine logging configuration.

    The fields and their validation live in the native `ceres.__internal__.core.LoggingConfig`, this
    subclass wires the class into Pydantic and converts level values into `Level`. Each field
    controls a different sink, `output` and `store` set minimum levels for the streamed and
    persisted log streams, the boolean-or-level fields enable optional logging of specific
    record types and accept either a level (enable at that level) or a boolean (enable at the
    default level when `True`, disable when `False`).
    """

    if TYPE_CHECKING:

        @property
        @override
        def output(self) -> Level: ...

        @property
        @override
        def store(self) -> Level: ...

        @property
        @override
        def events(self) -> bool | Level: ...

        @property
        @override
        def messages(self) -> bool | Level: ...

        @property
        @override
        def particles(self) -> bool | Level: ...

        @property
        @override
        def alerts(self) -> bool | Level: ...

    __field_wrappers__ = {
        "output": Level,
        "store": Level,
        "events": _level_or_bool,
        "messages": _level_or_bool,
        "particles": _level_or_bool,
        "alerts": _level_or_bool,
    }

    def merged(self, other: _CoreLoggingConfig) -> Self:
        """Overlay another configuration's explicitly-set fields onto this one."""
        return type(self)(**{**self.provided(), **other.provided()})


class SchedulingConfig(RustConfigModel, _CoreSchedulingConfig):
    """How late the scheduled jobs, pruners and exporter runs of a component tree may start.

    The fields and their validation live in the native `ceres.__internal__.core.SchedulingConfig`,
    this subclass only wires the class into Pydantic.
    """


class EngineMetricsConfig(RustConfigModel, _CoreEngineMetricsConfig):
    """How often the engine measures the resources it uses and how long it keeps their metrics.

    The fields and their validation live in the native
    `ceres.__internal__.core.EngineMetricsConfig`, this subclass only wires the class into
    Pydantic.
    """


class EngineConfig(RustConfigModel, _CoreEngineConfig):
    """Settings for the engine itself rather than its components.

    The fields and their validation live in the native `ceres.__internal__.core.EngineConfig`,
    this subclass only wires the class into Pydantic.
    """


class JobConfig(DataObject):
    """Configuration for a scheduled job that calls a component's procedure.

    A job names the procedure to call, the component to call it on, the schedule on which to
    call it, and how many retries to attempt on failure. A component's jobs call its own
    procedures unless they name another component, and an engine's jobs always name one.
    """

    name: Name
    """Unique job name within its component or engine, the procedure's name when omitted."""

    component: DynamicAddress | None = None
    """Component the job calls, resolved under the job's own component when relative.

    The job's own component when omitted, which an engine job cannot omit.
    """

    call: Name
    """Name of the procedure to call, a query or an action."""

    arguments: Mapping[Name, Any] | None = None
    """Keyword arguments passed to the procedure when it is called."""

    schedule: ScheduleExpr
    """Schedule controlling when the job runs."""

    retries: NonNegativeInt = 0
    """Number of additional attempts if the procedure raises."""

    retry_delay: PositiveTimeDelta = timedelta(seconds=5)
    """Delay between retry attempts."""

    grace: PositiveTimeDelta | None = None
    """How late a scheduled run may start, the component's `scheduling.grace` when omitted."""

    @model_validator(mode="before")
    @to_kwargs
    @classmethod
    def _validate_name_as_call(cls, data: Any) -> Any:
        if isinstance(data, Mapping):
            if "action" in data:
                raise ValueError(
                    "a job names the procedure it calls with `call:`, such as "
                    f"`call: {data['action']}`, not with `action:`"
                )

            # The procedure's name is a sensible default identifier for a job that calls it.
            if "call" in data and "name" not in data:
                data = {**data}
                data["name"] = data["call"]

        return data


def _get_connection_class() -> type[Connection]:
    from ceres.connection import Connection

    return Connection


class ConnectionConfig(DataObject):
    """Configuration for a single named connection on a component.

    The `class` field selects a `Connection` subclass to instantiate, `arguments` are
    validated against that class's schema before instantiation so that misconfiguration
    surfaces at config-load time rather than at component start.
    """

    name: Name
    """Connection name, unique within the owning component."""
    label: NonBlankStr | None = None
    """Human-readable name shown in place of `name` wherever the connection is listed."""
    description: NonBlankStr | None = None
    """What the connection carries."""

    cls: ImportString[type[Connection]] = Field(
        default_factory=_get_connection_class,
        validation_alias="class",
        serialization_alias="class",
    )
    """`Connection` subclass to instantiate, defaults to the base `Connection` class."""

    arguments: Mapping[str, Any] = Field(default_factory=dict)
    """Keyword arguments passed to the connection constructor."""

    @field_validator("cls")
    def _validate_cls(cls, value: object) -> ImportString[type[Connection]]:
        from ceres.connection import Connection

        if not isinstance(value, type) or not issubclass(value, Connection):
            raise ValueError("`class` must be a subclass of `ceres.connection.Connection`")

        return value

    @model_validator(mode="after")
    def _validate_arguments(self) -> Self:
        # Eagerly validate constructor arguments so configuration errors surface during
        # config load rather than at connection instantiation time.
        validate(self.cls, self.arguments)
        return self

    def create(self) -> Connection:
        """Instantiate the configured `Connection`."""
        return validate(self.cls, self.arguments)


_RECORD_FILTERS: Final[Mapping[EntityType, type[Any]]] = {
    EntityType.MESSAGE: MessageFilter,
    EntityType.PARTICLE: ParticleFilter,
    EntityType.ALERT: AlertFilter,
    EntityType.LOG_ENTRY: LogEntryFilter,
}
"""The filter class of each record kind a pruner or exporter selects from."""


def _refuse_filter_key(data: object, owner: str) -> object:
    """Refuse the `filter:` key with the `where:` that replaces it, before pydantic reports it
    as merely unknown."""
    if isinstance(data, Mapping) and "filter" in data:
        raise ValueError(
            f"a {owner} selects records with `where:` and its conditions, such as "
            "`where: {connection: navigation}`, not with `filter:`"
        )

    return data


class _PrunerConfig[TFilter](DataObject):
    name: Name
    prunes: EntityType
    schedule: ScheduleExpr
    where: Condition
    """Records to delete. A component's pruner deletes only its own unless the condition names an
    address."""

    grace: PositiveTimeDelta | None = None
    """How late a scheduled run may start, the component's `scheduling.grace` when omitted."""

    @property
    def filter(self) -> TFilter:
        """The filter of the records the pruner deletes."""
        return cast("TFilter", _RECORD_FILTERS[self.prunes](where=[self.where.to_json()]))

    @model_validator(mode="before")
    @classmethod
    def _refuse_filter(cls, data: object) -> object:
        return _refuse_filter_key(data, "pruner")

    @model_validator(mode="after")
    def _validate_where(self) -> Self:
        self.where.canonical(_RECORD_FILTERS[self.prunes].__table__)
        return self


class MessagePrunerConfig(_PrunerConfig[MessageFilter]):
    """Pruner configuration that periodically deletes matching `Message` records."""

    prunes: Literal[EntityType.MESSAGE] = EntityType.MESSAGE


class ParticlePrunerConfig(_PrunerConfig[ParticleFilter]):
    """Pruner configuration that periodically deletes matching `Particle` records."""

    prunes: Literal[EntityType.PARTICLE] = EntityType.PARTICLE


class AlertPrunerConfig(_PrunerConfig[AlertFilter]):
    """Pruner configuration that periodically deletes matching `Alert` records."""

    prunes: Literal[EntityType.ALERT] = EntityType.ALERT


class LogEntryPrunerConfig(_PrunerConfig[LogEntryFilter]):
    """Pruner configuration that periodically deletes matching `LogEntry` records."""

    prunes: Literal[EntityType.LOG_ENTRY] = EntityType.LOG_ENTRY


PrunerConfig: TypeAlias = (
    MessagePrunerConfig | ParticlePrunerConfig | AlertPrunerConfig | LogEntryPrunerConfig
)
"""Discriminated union of pruner configurations, dispatched by the `prunes` field."""


class ExporterPeriod(StrEnum):
    """Time one export file covers, starting at a UTC boundary."""

    HOUR = "hour"
    DAY = "day"
    MONTH = "month"
    ALL = "all"


class ExporterFormatConfig(DataObject):
    """A custom export writer, a `ceres.exporter.ExportWriter` subclass and its arguments."""

    if TYPE_CHECKING:
        cls: ImportString[type[ExportWriter]]
    else:
        cls: ImportString[object] = Field(
            validation_alias="class",
            serialization_alias="class",
        )

    arguments: Mapping[str, Any] = Field(default_factory=dict)
    """Keyword arguments the writer class is created with."""

    @field_validator("cls", mode="wrap")
    def _validate_cls(cls, value: object, handler: ValidatorFunctionWrapHandler) -> object:
        from ceres.exporter import BUILTIN_WRITERS, ExportWriter

        # A built-in format's short name passes it arguments, which its bare name cannot.
        if isinstance(value, str) and value in BUILTIN_WRITERS:
            return BUILTIN_WRITERS[value]

        value = handler(value)
        if not (isinstance(value, type) and issubclass(value, ExportWriter)):
            raise ValueError("class must be a subclass of `ceres.exporter.ExportWriter`")

        for name, builtin in BUILTIN_WRITERS.items():
            if value is builtin:
                raise ValueError(f"name the built-in format as `format: {name}`")

        return value

    @model_validator(mode="after")
    def _validate_arguments(self) -> Self:
        validate(self.cls, self.arguments)
        return self


class _ExporterConfig[TFilter: MessageFilter | ParticleFilter | AlertFilter | LogEntryFilter](
    DataObject
):
    name: Name
    """Exporter name, unique within its component."""

    exports: EntityType
    """Record kind the exporter writes."""

    where: Condition | None = None
    """Records to export, every record of the kind at the component when omitted."""

    format: Literal["csv", "jsonl", "netcdf", "raw"] | ExporterFormatConfig
    """A built-in format by name, or a custom writer class with its arguments."""

    fields: str | Sequence[str] | Mapping[str, str | None] | None = None
    """Columns to write, in order, each optionally renamed, every column when omitted.

    A comma-separated string or a list of `alias:field` specs, split on the last colon so an
    alias may hold colons, or a mapping of alias to field. A bare spec or a null field keeps
    the field's own name. A field holding nested columns selects all of them under its alias.
    """

    mount: NonBlankStr = "output"
    """Name of the component's mount the files live under, a field declared with `Mount.Field`."""

    period: ExporterPeriod
    """Time one file covers."""

    path: NonBlankStr | None = None
    """`PathTemplate` file name of the period, with `{exporter}`, written into the mount's layout
    folder for the period, `{exporter}_{yyyy}{MM}{dd}` and its like for the period when omitted.

    Folder and name render at the period's UTC start whatever the mount's zone. The format adds
    its extension, so the path ends without one.
    """

    live: bool | None = None
    """Whether new records reach the files as they arrive, the format's `appendable` when
    omitted."""

    interval: timedelta = Field(default=timedelta(seconds=5), ge=timedelta(seconds=1))
    """How often live export writes the records stored since its last write."""

    schedule: ScheduleExpr | None = None
    """When to write the recent periods' files from the database, never when omitted."""

    grace: PositiveTimeDelta | None = None
    """How late a scheduled run may start, the component's `scheduling.grace` when omitted."""

    lookback: PositiveInt | None = None
    """Periods before the current one each scheduled run covers, 1 when omitted."""

    def filter_class(self) -> type[TFilter]:
        """Return the filter class of the exported kind."""
        return cast("type[TFilter]", _RECORD_FILTERS[self.exports])

    @property
    def filter(self) -> TFilter | None:
        """The filter of the records the exporter writes, `None` for every record."""
        if self.where is None:
            return None

        return self.filter_class()(where=[self.where.to_json()])

    def particle_class(self) -> type[Particle[Any]] | None:
        """Return the particle class whose data fields become columns, `None` for none."""
        return None

    @property
    def format_name(self) -> str:
        """The built-in format's name, or the custom writer class's qualified name."""
        from ceres.exporter import BUILTIN_WRITERS

        if isinstance(self.format, str):
            return self.format

        for name, builtin in BUILTIN_WRITERS.items():
            if self.format.cls is builtin:
                return name

        return f"{self.format.cls.__module__}.{self.format.cls.__qualname__}"

    @property
    def writer_class(self) -> type[ExportWriter]:
        """The configured format's class."""
        from ceres.exporter import BUILTIN_WRITERS

        return BUILTIN_WRITERS[self.format] if isinstance(self.format, str) else self.format.cls

    def create_writer(self) -> ExportWriter:
        """Create the configured format."""
        from ceres.exporter import BUILTIN_WRITERS

        if isinstance(self.format, str):
            return BUILTIN_WRITERS[self.format]()

        return validate(self.format.cls, self.format.arguments)

    def create_schema(self) -> ExportSchema:
        """Return the columns of the exporter's files."""
        from ceres.exporter import ExportSchema

        return ExportSchema.create(self.exports, self.particle_class(), self.name, self.field_specs)

    @property
    def field_specs(self) -> list[tuple[str, str]]:
        """The ordered `(alias, field)` pairs `fields` names, empty for every column."""
        if self.fields is None:
            return []
        if isinstance(self.fields, Mapping):
            return [
                (alias, alias if field is None else field) for alias, field in self.fields.items()
            ]

        specs = [self.fields] if isinstance(self.fields, str) else list(self.fields)
        pairs: list[tuple[str, str]] = []
        for spec in (part.strip() for text in specs for part in text.split(",")):
            if spec:
                alias, _, field = spec.rpartition(":")
                pairs.append((alias or field, field))

        return pairs

    def create_path(self) -> ExportPath:
        """Return the exporter's checked path template."""
        from ceres.exporter import ExportPath

        return ExportPath.create(
            self.path_source,
            self.period,
            self.name,
            self.__pinned_connection(),
            self.create_writer().extension,
        )

    @property
    def path_source(self) -> str:
        """File name template of each period without its extension, the period's default when
        `path` is omitted."""
        from ceres.exporter import _DEFAULT_PATHS

        return self.path if self.path is not None else _DEFAULT_PATHS[self.period]

    @property
    def is_live(self) -> bool:
        """Whether new records reach the files as they arrive."""
        return self.live if self.live is not None else self.create_writer().appendable

    def __pinned_connection(self) -> str | None:
        pinned = None if self.where is None else self.where.pinned("connection")
        if pinned is not None and len(pinned) == 1:
            return str(pinned[0])

        return None

    @model_validator(mode="before")
    @classmethod
    def _refuse_filter(cls, data: object) -> object:
        return _refuse_filter_key(data, "exporter")

    @model_validator(mode="after")
    def _validate_exporter(self) -> Self:
        format = self.create_writer()
        if format.exports is not None and self.exports not in format.exports:
            raise ValueError(f"format `{self.format_name}` cannot export {self.exports} records")

        # A live wake and a later re-run query at different times, so a condition on a record's
        # age, which `after` and `before` durations become, would select different rows.
        if self.where is not None and self.where.canonical(self.filter_class().__table__).mentions(
            "age"
        ):
            raise ValueError(
                "an exporter's `where` cannot read `age` or take a duration in `after` or "
                "`before`, since it must select the same rows whenever it runs"
            )

        self.create_path()
        if self.fields is not None and not format.selects:
            raise ValueError(
                f"format `{self.format_name}` writes no columns, so it takes no `fields`"
            )

        format.check(self.create_schema())

        if self.period == ExporterPeriod.ALL and self.is_live and not format.appendable:
            raise ValueError(
                f"format `{self.format_name}` rewrites its whole file, so a live exporter "
                "needs a period shorter than `all`"
            )

        if self.schedule is None and self.lookback is not None:
            raise ValueError("`lookback` needs a `schedule`")

        if self.period == ExporterPeriod.ALL and self.lookback is not None:
            raise ValueError("a `period: all` exporter has one file, so it takes no `lookback`")

        if self.period == ExporterPeriod.ALL and self.schedule is not None:
            raise ValueError(
                "a `period: all` file starts before any stored record, so a scheduled run "
                "would never write it again"
            )

        return self


class MessageExporterConfig(_ExporterConfig[MessageFilter]):
    """Exporter configuration that writes stored `Message` records to files."""

    exports: Literal[EntityType.MESSAGE] = EntityType.MESSAGE


class ParticleExporterConfig(_ExporterConfig[ParticleFilter]):
    """Exporter configuration that writes stored `Particle` records to files."""

    exports: Literal[EntityType.PARTICLE] = EntityType.PARTICLE

    if TYPE_CHECKING:
        type: ImportString[builtins.type[Particle[Any]]] | None = None
    else:
        type: ImportString[object] | None = None
        """Particle class to export, whose data fields become columns.

        A format whose columns are fixed, such as `csv`, needs it.
        """

    @field_validator("type")
    def _validate_type(cls, value: object) -> object:
        from ceres.particle import Particle, _get_cls_particle_type

        if value is None:
            return value
        if not (isinstance(value, builtins.type) and issubclass(value, Particle)):
            raise ValueError("type must be a subclass of `ceres.particle.Particle`")
        if _get_cls_particle_type(value) is None:
            raise ValueError("type must be a concrete particle class with a `type` value")

        return value

    @override
    def particle_class(self) -> builtins.type[Particle[Any]] | None:
        return cast("builtins.type[Particle[Any]] | None", self.type)

    @model_validator(mode="after")
    def _validate_particle(self) -> Self:
        if self.type is None and self.create_writer().schema_bound:
            raise ValueError(
                f"format `{self.format_name}` has fixed columns, so exporter '{self.name}' "
                "needs a particle `type`"
            )

        return self


class AlertExporterConfig(_ExporterConfig[AlertFilter]):
    """Exporter configuration that writes stored `Alert` records to files."""

    exports: Literal[EntityType.ALERT] = EntityType.ALERT


class LogEntryExporterConfig(_ExporterConfig[LogEntryFilter]):
    """Exporter configuration that writes stored `LogEntry` records to files."""

    exports: Literal[EntityType.LOG_ENTRY] = EntityType.LOG_ENTRY


ExporterConfig: TypeAlias = (
    MessageExporterConfig | ParticleExporterConfig | AlertExporterConfig | LogEntryExporterConfig
)
"""Discriminated union of exporter configurations, dispatched by the `exports` field."""


class _SieveConfig(DataObject):
    type: Literal["class", "method"]
    name: Name
    stored: bool = True
    retries: NonNegativeInt | None = None
    retry_delay: PositiveTimeDelta = timedelta(seconds=5)
    where: Condition | None = None
    """Messages the sieve reads, every message of the component when omitted."""

    buffer_size: ByteSize | None = Field(default=None, gt=0)
    buffer_drop: ByteSize | None = Field(default=None, gt=0)

    @property
    def filter(self) -> MessageFilter | None:
        """The filter of the messages the sieve reads, `None` for every message."""
        if self.where is None:
            return None

        return MessageFilter(where=[self.where.to_json()])

    @model_validator(mode="before")
    @classmethod
    def _refuse_filter(cls, data: object) -> object:
        return _refuse_filter_key(data, "sieve")

    @model_validator(mode="after")
    def _validate_where(self) -> Self:
        if self.where is not None:
            self.where.canonical(MessageFilter.__table__)

        return self

    @abstractmethod
    def create(self, component: Component) -> Sieve:
        """Instantiate the configured `Sieve` for `component`."""
        ...


class ClassSieveConfig(_SieveConfig):
    """Sieve configuration that instantiates a `Sieve` subclass directly."""

    type: Literal["class"] = "class"
    if TYPE_CHECKING:
        cls: ImportString[type[Sieve]]
    else:
        cls: ImportString[object] = Field(
            validation_alias="class",
            serialization_alias="class",
        )

    arguments: Mapping[str, Any] = Field(default_factory=dict)

    @field_validator("cls")
    def _validate_cls(
        cls,
        value: ImportString[type[Sieve]],
    ) -> ImportString[type[Sieve]]:
        from ceres.sieves import Sieve

        if not issubclass(value, Sieve):
            raise ValueError("class must be a subclass of `ceres.sieves.Sieve`")

        return value

    @model_validator(mode="after")
    def _validate_arguments(self) -> Self:
        validate(self.cls, self.arguments)
        return self

    @override
    def create(self, component: Component) -> Sieve:
        """Instantiate the configured `Sieve` subclass with the stored arguments.

        Args:
            component: The owning component. Not used directly by `ClassSieveConfig`,
                but required by the `_SieveConfig` interface.

        Returns:
            A validated instance of `self.cls`.
        """
        return validate(self.cls, self.arguments)


class MethodSieveConfig(_SieveConfig):
    """Sieve configuration that wraps a method on the owning component as a `FunctionSieve`."""

    type: Literal["method"] = "method"
    method: Name
    """Name of the method on the component to wrap."""

    connections: Sequence[Name] | None = None
    """Connections whose buffer settings should influence this sieve's buffering."""

    @override
    def create(self, component: Component) -> FunctionSieve:
        """Wrap the named method on `component` as a `FunctionSieve`.

        Buffer sizes are resolved by taking the maximum of any explicitly configured
        value and the buffer sizes of associated connections, falling back to the
        project defaults when nothing is specified.

        Args:
            component: The component whose method should be wrapped.

        Returns:
            A `FunctionSieve` backed by the resolved method and buffer settings.
        """
        from ceres.sieves import FunctionSieve

        method = getattr(component, self.method)
        applied_buffer_size = self.buffer_size
        applied_buffer_drop = self.buffer_drop

        # Combine explicitly listed connections with any connection the condition pins, the
        # sieve's effective buffer settings derive from the union.
        connection_names: list[str] = list(self.connections or ())
        if self.where is not None:
            connection_names.extend(str(name) for name in self.where.pinned("connection") or ())

        # When buffer sizes are not pinned on the sieve, scale them up to the largest
        # buffer of any associated connection so that bursts from a fast connection do
        # not overflow the sieve's queue.
        for connection_name in uniq(connection_names):
            connection = component.system.connections.get(connection_name)
            if connection is None:
                continue

            if self.buffer_size is None:
                if applied_buffer_size is None or connection.buffer_size > applied_buffer_size:
                    applied_buffer_size = connection.buffer_size
            if self.buffer_drop is None:
                if applied_buffer_drop is None or connection.buffer_drop > applied_buffer_drop:
                    applied_buffer_drop = connection.buffer_drop

        if applied_buffer_size is None:
            applied_buffer_size = DEFAULT_BUFFER_SIZE
        if applied_buffer_drop is None:
            applied_buffer_drop = DEFAULT_BUFFER_DROP

        return FunctionSieve(
            function=method,
            buffer_size=applied_buffer_size,
            buffer_drop=applied_buffer_drop,
        )


SieveConfig: TypeAlias = ClassSieveConfig | MethodSieveConfig
"""Discriminated union of sieve configurations, dispatched by the `type` field."""


def _get_component_class() -> type[Component]:
    from ceres.component import Component

    return Component


def collect_unresolved_reference_errors(
    components: Iterable[Component],
    skip: Callable[[Reference], bool] | None = None,
) -> list[ComponentError]:
    """Re-resolve every component's references and report those that still do not resolve.

    Run this after every top-level tree exists so absolute cross-tree references can route
    through the engine. Intra-tree references have already been resolved during creation.

    Args:
        components: The components whose references to re-synchronize.
        skip: Optional predicate that returns `True` for a reference whose non-resolution should
            not be reported, used to defer cross-tree references until every tree exists.

    Returns:
        A `ComponentReferenceInvalidError` for each reference that remains unresolved.
    """
    from ceres.reference import unref

    errors: list[ComponentError] = []
    for component in components:
        _, unresolved = component.system.sync_references()
        for reference in unresolved:
            if skip is not None and skip(reference):
                continue

            errors.append(
                ComponentReferenceInvalidError(
                    address=component.system.address,
                    referenced=reference.__reference_ultimate_target__,
                    expected=reference.__reference_constraint__ or Component,
                    actual=type(unref(reference)),
                )
            )

    return errors


class ComponentAccessLevel(OrderedStrEnum):
    """Access level controlling what a user may do with a component.

    The hierarchy is strict: each level implies all levels below it. `DENY` is only valid
    as a default access level on a component definition and means no access unless
    explicitly granted.

    Defined here rather than in `ceres.component` because `ComponentConfig` needs it as a
    field type and `ceres.component` already imports from this module at load time.
    `ceres.component` re-exports this enum for API discoverability.
    """

    DENY = "deny"
    """No access, the component is invisible to the user."""
    VIEW = "view"
    """Can see the component and view its data."""
    OPERATE = "operate"
    """Can invoke actions and send data on connections."""
    MANAGE = "manage"
    """Can change configuration and manage permissions."""


RawComponentAccessLevel = Literal["deny", "view", "operate", "manage"]
ComponentAccessLevelInput = ComponentAccessLevel | RawComponentAccessLevel


class ComponentConfig(DataObject):
    """Configuration tree for a single component and any nested child components.

    A `ComponentConfig` is the unit users edit in YAML, it selects the component class to
    instantiate, supplies constructor arguments, and declares the component's connections,
    sieves, jobs, pruners, and child components.
    """

    name: Name
    """Component name, unique within its parent and used to build the component address."""

    cls: ImportString[type[Component]] = Field(
        default_factory=_get_component_class,
        validation_alias="class",
        serialization_alias="class",
    )
    """`Component` subclass to instantiate, defaults to the base `Component` class."""

    arguments: dict[str, Any] = Field(default_factory=dict)
    """Keyword arguments passed to the component constructor."""

    logging: LoggingConfig | None = None
    """Per-component logging overrides, falls back to the engine config when omitted."""

    scheduling: SchedulingConfig | None = None
    """Scheduling options of this component and its children, the container's when omitted."""

    tags: list[str] = Field(default_factory=list)
    """Arbitrary labels for cross-cutting permission grants."""

    access: ComponentAccessLevel | None = None
    """Default access level for this component, inherited by children when not overridden."""

    connections: list[ConnectionConfig] = Field(default_factory=list)
    """Connections owned by this component."""

    sieves: list[SieveConfig] = Field(default_factory=list)
    """Sieves owned by this component."""

    jobs: list[JobConfig] = Field(default_factory=list)
    """Scheduled jobs owned by this component."""

    pruners: list[Annotated[PrunerConfig, Field(discriminator="prunes")]] = Field(
        default_factory=list
    )
    """Pruners owned by this component."""

    exporters: list[Annotated[ExporterConfig, Field(discriminator="exports")]] = Field(
        default_factory=list
    )
    """Exporters owned by this component."""

    components: list[ComponentConfig] = Field(default_factory=list)
    """Nested child component configurations."""

    # The project of the file this configuration was read from, passed again to validation
    # when the component is created. No field holds it, so it never serializes and reload
    # never compares it. `copy.copy`, `copy.deepcopy`, and `dataclasses.replace` drop it.
    if TYPE_CHECKING:
        _project: Project | None = dataclasses.field(init=False, repr=False, compare=False)
    else:
        _project = None

    @field_validator("cls")
    def _validate_cls(cls, value: ImportString[type]) -> ImportString[type[Component]]:
        from ceres.component import Component

        if not issubclass(value, Component):
            raise ValueError("class must be a subclass of `ceres.component.Component`")

        return value

    @model_validator(mode="after")
    def _validate_arguments(self, info: ValidationInfo) -> Self:
        # Reserve the `__with` prefix for internal injection of name, config, and container
        # during component construction, user-supplied arguments must not collide.
        for argument in self.arguments:
            if argument.startswith("__with"):
                raise ValueError(f"arguments starting with '__with' are reserved, got '{argument}'")

        self._project = Project.from_context(info.context)
        validate(self.cls, self.arguments, context=self._validation_context)
        return self

    @field_validator("name")
    def _validate_name(cls, value: Name) -> Name:
        if value == "all":
            raise ValueError("'all' is a disallowed component name")

        return value

    @field_validator("pruners", check_fields=False)
    def _validate_pruners(
        cls,
        pruners: list[PrunerConfig],
        info: ValidationInfo,
    ) -> list[PrunerConfig]:
        name: str = info.data.get("name", "<ERROR>")
        for pruner_name, group in group_by(pruners, lambda current: current.name):
            if len(list(group)) > 1:
                raise ValueError(f"duplicate pruner name '{pruner_name}' in component '{name}'")

        return pruners

    @field_validator("exporters", check_fields=False)
    def _validate_exporters(
        cls,
        exporters: list[ExporterConfig],
        info: ValidationInfo,
    ) -> list[ExporterConfig]:
        name: str = info.data.get("name", "<ERROR>")
        for exporter_name, group in group_by(exporters, lambda current: current.name):
            if len(list(group)) > 1:
                raise ValueError(f"duplicate exporter name '{exporter_name}' in component '{name}'")

        return exporters

    @model_validator(mode="after")
    def _validate_exporter_mounts(self) -> Self:
        from ceres.component import get_mount_bindings

        bindings = get_mount_bindings(self.cls)
        for exporter in self.exporters:
            binding = bindings.get(exporter.mount)
            if binding is None:
                raise ValueError(
                    f"exporter '{exporter.name}' writes to mount '{exporter.mount}', which no "
                    f"`Mount.Field` of `{self.cls.__qualname__}` declares"
                )

            if not binding.writable:
                raise ValueError(
                    f"exporter '{exporter.name}' writes to mount '{exporter.mount}', which is "
                    "read-only"
                )

        return self

    @field_validator("sieves", check_fields=False)
    def _validate_sieves(
        cls,
        sieves: list[SieveConfig],
        info: ValidationInfo,
    ) -> list[SieveConfig]:
        name: str = info.data.get("name", "<ERROR>")
        for sieve_name, group in group_by(sieves, lambda current: current.name):
            if len(list(group)) > 1:
                raise ValueError(f"duplicate sieve name '{sieve_name}' in component '{name}'")

        return sieves

    @field_validator("components", check_fields=False)
    def _validate_components(
        cls,
        components: list[ComponentConfig],
        info: ValidationInfo,
    ) -> list[ComponentConfig]:
        name: str = info.data.get("name", "<ERROR>")
        for component_name, group in group_by(components, lambda current: current.name):
            if len(list(group)) > 1:
                raise ValueError(
                    f"duplicate component name '{component_name}' in component '{name}'"
                )

        return components

    @property
    def _validation_context(self) -> dict[str, Any] | None:
        return None if self._project is None else {"project": self._project}

    def create(
        self,
        container: Component | ComponentSystem | Engine | None = None,
    ) -> Component:
        """Instantiate this component and any nested children inside `container`.

        Args:
            container: The parent component, component system, or engine to attach
                the new component to. Pass `None` to construct a detached top-level
                component.

        Returns:
            The instantiated component, fully wired with children and references resolved.

        Raises:
            ComponentCombinedError: If any errors are encountered while constructing the
                component tree.
        """
        container = as_component_system(container) or as_engine(container)
        instance, errors = self._try_create(container)
        if errors or instance is None:
            raise ComponentCombinedError(errors=errors)

        return instance

    def _try_create(
        self,
        container: ComponentSystem | Engine | None,
    ) -> tuple[Component | None, list[ComponentError]]:
        parent = as_component_system(container)
        if parent is not None:
            address = parent.address / self.name
        else:
            address = Address(f"@{self.name}")

        # Top-level trees under an engine are created one at a time so an absolute
        # reference into a sibling tree cannot resolve until every tree exists. Defer those
        # out of the per-tree check and let the engine validate them across all trees.
        defer_absolute = as_engine(container) is not None

        def skip(reference: Reference) -> bool:
            target = reference.__reference_ultimate_target__
            return defer_absolute and isinstance(target, DynamicAddress) and target.is_absolute

        errors: list[ComponentError] = []
        instance = self._create(
            address=address,
            container=container,
            errors=errors,
        )

        # Once the tree is built, walk every component and resolve cross-component
        # references, any references that cannot be resolved are reported as errors so
        # the caller can present them all at once.
        if instance is not None and not errors:
            errors.extend(
                collect_unresolved_reference_errors(
                    instance.system.get_components(inclusive=True),
                    skip=skip,
                )
            )

        # Detach a partially constructed tree on error so we never leak components into
        # the parent system.
        if errors and instance is not None:
            instance.system.detach()

        return instance, errors

    def _create(
        self,
        *,
        address: Address,
        container: ComponentSystem | Engine | None,
        errors: list[ComponentError],
    ) -> Component | None:
        try:
            # Reserved `__with_*` arguments inject the name, config, and container into
            # the component constructor without colliding with user arguments.
            instance = validate(
                self.cls,
                {
                    **self.arguments,
                    "__with_name__": self.name,
                    "__with_config__": self,
                    "__with_container__": container,
                },
                context=self._validation_context,
            )
        except ValidationError as error:
            errors.append(
                ComponentValidationError(
                    address=address,
                    problems=ValidationProblem.extract(error, self.arguments),
                )
            )
            return None
        except Exception as exception:
            errors.append(
                ComponentInitExceptionError(
                    address=address,
                    exception=trace(exception),
                )
            )
            return None

        for child_config in self.components:
            child_config._create(
                address=address / child_config.name,
                container=instance.system,
                errors=errors,
            )

        assert instance.system.container is container
        return instance

    def get_component(self, address: DynamicAddress) -> ComponentConfig | None:
        """Look up a nested component configuration by address.

        Args:
            address: Address relative to this configuration.

        Returns:
            The nested `ComponentConfig` at `address`, or `None` if any segment is
            missing.
        """
        current = self
        for name in address.names:
            if current is None:
                return None

            current = next((child for child in current.components if child.name == name), None)

        return current

    def get_component_class(self, address: DynamicAddress) -> type[Component] | None:
        """Look up the component class declared at `address`.

        Args:
            address: Address relative to this configuration.

        Returns:
            The `Component` subclass declared at `address`, or `None` if the address
            does not resolve.
        """
        config = self.get_component(address)
        if config is None:
            return None

        return config.cls


class ServiceConfig(RustConfigModel, _CoreServiceConfig):
    """Process-level options applied when running the engine as a system service.

    The fields and their validation live in the native `ceres.__internal__.core.ServiceConfig`, this
    subclass only wires the class into Pydantic.
    """


class ServerHTTPSConfig(RustConfigModel, _CoreServerHTTPSConfig):
    """The HTTPS listener of the engine's HTTP server.

    The fields and their validation live in the native
    `ceres.__internal__.core.ServerHTTPSConfig`, this subclass only wires the class into
    Pydantic.
    """


class ServerHTTPConfig(RustConfigModel, _CoreServerHTTPConfig):
    """The plain HTTP listener of the engine's HTTP server.

    The fields and their validation live in the native
    `ceres.__internal__.core.ServerHTTPConfig`, this subclass only wires the class into
    Pydantic.
    """


class ServerAuthenticationConfig(RustConfigModel, _CoreServerAuthenticationConfig):
    """Authentication settings for the engine's HTTP server.

    The fields and their validation live in the native
    `ceres.__internal__.core.ServerAuthenticationConfig`,
    this subclass only wires the class into Pydantic. The `secret` is never served over the
    API, the config routes drop it, along with every other credential in the configuration,
    through `scrub_credentials`.
    """


class ServerCORSConfig(RustConfigModel, _CoreServerCORSConfig):
    """Cross-origin resource sharing settings for the engine's HTTP server.

    The fields and their validation live in the native
    `ceres.__internal__.core.ServerCORSConfig`, this subclass only wires the class into
    Pydantic.
    """


class ServerCompressionConfig(RustConfigModel, _CoreServerCompressionConfig):
    """Response compression settings for the engine's HTTP server.

    The fields and their validation live in the native
    `ceres.__internal__.core.ServerCompressionConfig`, this subclass only wires the class
    into Pydantic.
    """


class ServerWebRTCConfig(RustConfigModel, _CoreServerWebRTCConfig):
    """Live video over WebRTC, which a browser plays with less delay than the MP4 stream.

    The fields and their validation live in the native
    `ceres.__internal__.core.ServerWebRTCConfig`, this subclass only wires the class into
    Pydantic.
    """


class ServerFilesConfig(RustConfigModel, _CoreServerFilesConfig):
    """What the console's file browser serves.

    The fields and their validation live in the native
    `ceres.__internal__.core.ServerFilesConfig`, this subclass only wires the class into
    Pydantic.
    """


class ServerConfig(RustConfigModel, _CoreServerConfig):
    """Configuration for the engine's HTTP server.

    The fields and their validation live in the native `ceres.__internal__.core.ServerConfig`, this
    subclass only wires the class into Pydantic.
    """


class ConsoleConfig(RustConfigModel, _CoreConsoleConfig):
    """Branding and layout options for the engine's web console.

    The fields and their validation live in the native `ceres.__internal__.core.ConsoleConfig`, this
    subclass only wires the class into Pydantic.
    """


class EmailConfig(RustConfigModel, _CoreEmailConfig):
    """The mail server the engine sends password reset and invitation mail through.

    The fields and their validation live in the native `ceres.__internal__.core.EmailConfig`, this
    subclass only wires the class into Pydantic.
    """


class DatabaseConfigHooks(RustConfigModel, _CoreDatabaseConfigHooks):
    """SQL statements executed at well-known points in the database lifecycle.

    The fields and their validation live in the native
    `ceres.__internal__.core.DatabaseConfigHooks`, this subclass only wires the class into
    Pydantic.
    """


class DatabaseBacklogConfig(RustConfigModel, _CoreDatabaseBacklogConfig):
    """How many unwritten records the engine holds while the database refuses writes.

    The fields and their validation live in the native
    `ceres.__internal__.core.DatabaseBacklogConfig`, this subclass only wires the class into
    Pydantic.
    """


class HashType(StrEnum):
    """Hashing algorithm selector for password storage."""

    BCRYPT = "bcrypt"
    ARGON2 = "argon2"


class BCryptHashingConfig(RustConfigModel, _CoreBCryptHashingConfig):
    """Configuration for the bcrypt password hashing algorithm.

    The fields and their validation live in the native
    `ceres.__internal__.core.BCryptHashingConfig`, this subclass wires the class into
    Pydantic and converts the selector into `HashType`.
    """

    if TYPE_CHECKING:

        @property
        @override
        def type(self) -> Literal[HashType.BCRYPT]: ...

    __type_tag__ = "bcrypt"
    __field_wrappers__ = {"type": HashType}


class Argon2HashingConfig(RustConfigModel, _CoreArgon2HashingConfig):
    """Configuration for the Argon2id password hashing algorithm.

    Default parameters mirror `argon2.profiles.RFC_9106_LOW_MEMORY`, callers can tune
    them to trade memory and CPU cost against latency. The fields and their validation
    live in the native `ceres.__internal__.core.Argon2HashingConfig`.
    """

    if TYPE_CHECKING:

        @property
        @override
        def type(self) -> Literal[HashType.ARGON2]: ...

    __type_tag__ = "argon2"
    __field_wrappers__ = {"type": HashType}


HashingConfig: TypeAlias = BCryptHashingConfig | Argon2HashingConfig
"""Union of hashing configurations, dispatched by the `type` field."""


class SQLiteDatabaseConfig(RustConfigModel, _CoreSQLiteDatabaseConfig):
    """Configuration for a SQLite-backed database, the default for local deployments.

    The fields and their validation live in the native
    `ceres.__internal__.core.SQLiteDatabaseConfig`, this subclass wires the class into
    Pydantic and converts the selector into `DatabaseType`.
    """

    if TYPE_CHECKING:

        @property
        @override
        def type(self) -> Literal[DatabaseType.SQLITE]: ...

    __type_tag__ = "sqlite"
    __field_wrappers__ = {"type": DatabaseType}


class TursoDatabaseConfig(SQLiteDatabaseConfig, _CoreTursoDatabaseConfig):
    """Configuration for a Turso-backed database, a SQLite-compatible file that allows
    concurrent writers.

    Turso reads and writes the same file format as SQLite and takes the same path settings so this
    inherits them. What it adds is MVCC journaling, which lets several connections write at once
    instead of serializing behind one writer.

    Left at its defaults this is a drop-in replacement for `SQLiteDatabaseConfig`. It writes an
    ordinary SQLite file either engine can open, and the suite passes against it exactly as it does
    against SQLite. `mvcc` is the one setting that changes that, in what it allows and in what it
    irreversibly does to the file.

    **Turning `mvcc` on converts the database file and the conversion cannot be undone.** MVCC
    rewrites the file into a format SQLite does not recognize, after which `sqlite3` reports "file
    is not a database" and every other SQLite tool fails the same way. Back the file up first and
    treat turning it on as a migration rather than as a setting. It is also off by default because
    overlapping writers are optimistic rather than blocking. Two transactions touching the same
    rows both proceed and the second fails when it commits so a caller has to be prepared to
    retry.

    What takes the setting up on is the record writer. A flush of buffered records opens a
    transaction that may overlap other writers, and one that loses a race is put back and written
    with the next flush. Every other write, and every migration, takes the write lock as it always
    did because those are neither frequent nor safe to run twice.

    Turso is compiled into Ceres so this backend needs nothing installed alongside it.
    """

    if TYPE_CHECKING:

        @property
        @override
        def type(self) -> Literal[DatabaseType.TURSO]: ...  # pyright: ignore[reportIncompatibleMethodOverride]

    __type_tag__ = "turso"


def _secret_or_none(value: str | None) -> SecretStr | None:
    """Wrap a native secret value into `SecretStr`."""
    if value is None:
        return None

    return SecretStr(value)


class PostgresDatabaseConfig(RustConfigModel, _CorePostgresDatabaseConfig):
    """Configuration for a PostgreSQL-backed database.

    The fields and their validation live in the native
    `ceres.__internal__.core.PostgresDatabaseConfig`, this subclass wires the class into
    Pydantic, converts the selector into `DatabaseType`, and wraps the password into
    `SecretStr`.
    """

    if TYPE_CHECKING:

        @property
        @override
        def type(self) -> Literal[DatabaseType.POSTGRES]: ...

        @property
        @override
        def password(self) -> SecretStr | None: ...  # pyright: ignore[reportIncompatibleMethodOverride]

    __type_tag__ = "postgres"
    __field_wrappers__ = {"type": DatabaseType, "password": _secret_or_none}


def _database_config_type(value: Any) -> Any:
    """Read the database union selector from a mapping or an instance."""
    if isinstance(value, Mapping):
        return value.get("type")

    return getattr(value, "type", None)


DatabaseConfig: TypeAlias = SQLiteDatabaseConfig | TursoDatabaseConfig | PostgresDatabaseConfig
"""Union of database configurations, dispatched by the `type` field."""


class ConfigCheckType(StrEnum):
    """Identifies optional checks performed during `Config.load`."""

    DATABASE = "database"
    """Verify the database is reachable and accepts connections."""

    COMPONENTS = "components"
    """Verify the component tree builds without errors."""

    SERVER = "server"
    """Verify the HTTPS listener's certificate and key load, or for a managed certificate, that
    its authority can sign one."""

    EMAIL = "email"
    """Verify the mail server accepts a connection and the sign-in. The engine skips it when
    starting so a mail outage cannot stop it."""

    @classmethod
    def all(cls) -> tuple[ConfigCheckType, ...]:
        """Return every defined check, useful as the default for `Config.load`."""
        return tuple(cls)


class ConfigMeta(DataObject, config=ConfigDict(extra="allow")):
    """Engine-level configuration without the component tree.

    `ConfigMeta` covers the fixed parts of a Ceres configuration (service options,
    HTTP server, console, database, logging). It allows extra fields so that tooling
    can layer additional metadata without requiring schema changes here. The full
    `Config` type extends `ConfigMeta` with the component tree.
    """

    service: ServiceConfig = Field(default_factory=ServiceConfig)
    server: ServerConfig = Field(default_factory=ServerConfig)
    console: ConsoleConfig = Field(default_factory=ConsoleConfig)
    database: Annotated[
        Annotated[SQLiteDatabaseConfig, Tag("sqlite")]
        | Annotated[TursoDatabaseConfig, Tag("turso")]
        | Annotated[PostgresDatabaseConfig, Tag("postgres")],
        Discriminator(_database_config_type),
    ] = Field(default_factory=SQLiteDatabaseConfig)
    logging: LoggingConfig = Field(default_factory=LoggingConfig)
    scheduling: SchedulingConfig = Field(default_factory=SchedulingConfig)
    engine: EngineConfig = Field(default_factory=EngineConfig)
    email: EmailConfig | None = None
    """The mail server the engine sends mail through, absent when it sends none."""

    @model_validator(mode="after")
    def _validate_email_address(self) -> Self:
        if self.email is not None and self.console.url is None:
            raise ValueError(
                "`console.url` is required with `email` because links in mail point at it."
            )

        return self

    @field_validator("server")
    def _validate_mount_layouts(cls, server: ServerConfig) -> ServerConfig:
        # The native section stores each engine mount's layout and zone as text, and the
        # grammar lives in Python, so a bad one fails here at load rather than at a request.
        # The probe render refuses a name no engine mount has, such as `{component}`.
        names = {"project": "x", "host": "x"}
        for name, setting in server.files.mounts.items():
            layout, zone = setting.get("layout"), setting.get("zone")
            try:
                if layout:
                    PathLayout(layout).render(datetime.now(UTC), values={**names, "mount": name})

                if zone:
                    resolve_zone(zone)
            except ValueError as error:
                raise ValueError(f"engine mount '{name}': {error}") from error

        return server

    @classmethod
    def read(cls, source: ConfigSource[Self]) -> Self:
        """Read and validate a configuration from a path, mapping, or existing instance.

        A relative `Mount` path in a file resolves against the file's directory, and one in a
        mapping against the current directory.

        Args:
            source: A path to a YAML file, an in-memory mapping, or an already-validated
                instance of this class.

        Returns:
            A validated configuration instance.

        Raises:
            ConfigReadError: If the source path cannot be resolved or the file cannot be
                read.
            ConfigParseError: If the YAML content cannot be parsed.
            ConfigInvalidSourceError: If the source type is not supported.
            ConfigValidationError: If the parsed data fails schema validation.
        """
        import yaml
        from yaml import MarkedYAMLError, YAMLError

        if isinstance(source, cls):
            return source

        context: dict[str, Any] | None = None
        if isinstance(source, Mapping):
            data = source
        elif isinstance(source, Path):
            try:
                path = source.resolve()
            except Exception:
                raise ConfigReadError(message=f"path '{source}' could not be resolved")

            try:
                with open(path) as stream:
                    data = yaml.safe_load(stream)
            except OSError:
                raise ConfigReadError(message=f"failed to read file at '{path}'")
            except YAMLError as error:
                message: str | None = None
                location: ConfigParseErrorLocation | None = None

                if isinstance(error, MarkedYAMLError):
                    message = error.problem

                    if error.problem_mark:
                        location = ConfigParseErrorLocation(
                            line=error.problem_mark.line,
                            column=error.problem_mark.column,
                        )

                raise ConfigParseError(message=message, location=location)

            context = {"project": Project(source)}
        else:
            raise ConfigInvalidSourceError(message=f"invalid source type: {type(source)}")

        try:
            instance = validate(cls, data, context=context)
        except ValidationError as error:
            raise ConfigValidationError(problems=ValidationProblem.extract(error, data))

        return instance

    @classmethod
    async def load(
        cls,
        config: ConfigSource[Self],
        *,
        checks: Sequence[ConfigCheckType] = ConfigCheckType.all(),
    ) -> Self:
        """Read a configuration and run optional sanity checks before returning it.

        Args:
            config: Source to load the configuration from, accepts the same forms as
                `read`.
            checks: Subset of checks to perform, defaults to running every defined check.

        Returns:
            The validated configuration.

        Raises:
            ConfigCombinedError: If any check failures or read errors are encountered.
        """
        errors: list[ConfigError] = []
        config = cls.read(config)

        if ConfigCheckType.DATABASE in checks:
            errors.extend(await config._check_database())
        if ConfigCheckType.COMPONENTS in checks:
            errors.extend(await config._check_components())
        if ConfigCheckType.SERVER in checks:
            errors.extend(config._check_server())
        if ConfigCheckType.EMAIL in checks:
            errors.extend(await config._check_email())

        if errors:
            raise ConfigCombinedError(errors=errors)

        return config

    async def _check_database(self) -> list[DatabaseError]:
        from ceres.database import Database

        database = Database(self.database)
        try:
            await database._store().fetch("SELECT 1", [])
        except Error as error:
            if isinstance(error, DatabaseError):
                return [error]

            return [DatabaseUnexpectedError(reason=error.type)]
        except Exception as exception:
            return [DatabaseUnreachableError(reason=str(exception))]

        return []

    async def _check_components(self) -> list[ComponentError]:
        return []

    def _check_server(self) -> list[ConfigValidationError]:
        from ceres.__internal__.core import NativeServer

        try:
            NativeServer.certificate_status(self.server)
        except ValueError as error:
            problem = ValidationProblem(
                type="value_error", location=["server", "https"], message=str(error)
            )
            return [ConfigValidationError(problems=[problem])]

        return []

    async def _check_email(self) -> list[ConfigValidationError]:
        from ceres.__internal__.core import NativeServer

        if self.email is None:
            return []

        try:
            await NativeServer.check_mail(self.email)
        except (ConnectionError, ValueError) as error:
            problem = ValidationProblem(type="value_error", location=["email"], message=str(error))
            return [ConfigValidationError(problems=[problem])]

        return []


class Config(ConfigMeta, config={"extra": "forbid"}):
    """Top-level Ceres configuration, including the component tree.

    `Config` is the strict, fully-typed view of a configuration file. Unknown fields
    are rejected here so users get clear errors for typos. `components` holds every
    top-level component configuration, there is no implicit wrapping root component.
    """

    components: list[ComponentConfig] = Field(default_factory=list)
    """Top-level component configurations, the engine's components."""

    tags: list[str] = Field(default_factory=list)
    """Tags inherited by every component that does not override them."""

    access: ComponentAccessLevel | None = None
    """Default access level for components with none declared in their ancestor chain."""

    pruners: list[Annotated[PrunerConfig, Field(discriminator="prunes")]] = Field(
        default_factory=list
    )
    """Pruners for the whole engine, deleting from every record unless their `where` names an
    address."""

    jobs: list[JobConfig] = Field(default_factory=list)
    """Jobs for the whole engine, each naming the `component` it calls."""

    exporters: list[Annotated[ExporterConfig, Field(discriminator="exports")]] = Field(
        default_factory=list
    )
    """Exporters for the whole engine, exporting every record unless their `where` names an
    address, into a mount of `server.files.mounts`."""

    @field_validator("components")
    def _validate_components(cls, components: list[ComponentConfig]) -> list[ComponentConfig]:
        for component_name, group in group_by(components, lambda current: current.name):
            if len(list(group)) > 1:
                raise ValueError(f"duplicate top-level component name '{component_name}'")

        return components

    @field_validator("pruners")
    def _validate_pruners(cls, pruners: list[PrunerConfig]) -> list[PrunerConfig]:
        for name, group in group_by(pruners, lambda current: current.name):
            if len(list(group)) > 1:
                raise ValueError(f"duplicate engine pruner name '{name}'")

        return pruners

    @field_validator("jobs")
    def _validate_jobs(cls, jobs: list[JobConfig]) -> list[JobConfig]:
        for name, group in group_by(jobs, lambda current: current.name):
            if len(list(group)) > 1:
                raise ValueError(f"duplicate engine job name '{name}'")

        for job in jobs:
            if job.component is None:
                raise ValueError(f"engine job '{job.name}' needs the `component` it calls")

        return jobs

    @model_validator(mode="after")
    def _validate_exporters(self) -> Self:
        for name, group in group_by(self.exporters, lambda current: current.name):
            if len(list(group)) > 1:
                raise ValueError(f"duplicate engine exporter name '{name}'")

        mounts = self.server.files.mounts
        for exporter in self.exporters:
            setting = mounts.get(exporter.mount)
            if setting is None:
                raise ValueError(
                    f"engine exporter '{exporter.name}' writes to mount '{exporter.mount}', "
                    "which `server.files.mounts` does not list"
                )

            if setting["access"] in ("view", "none"):
                raise ValueError(
                    f"engine exporter '{exporter.name}' writes to mount '{exporter.mount}', "
                    "which is read-only"
                )

        return self

    @override
    async def _check_components(self) -> list[ComponentError]:
        from ceres.engine import Engine

        errors: list[ComponentError] = []

        # Create every top-level tree under a shared throwaway engine so absolute
        # cross-tree references resolve during checks exactly as they do at load time.
        engine = Engine()
        # Building a component emits registration events, and a check is a question, not
        # a run so they would describe a tree discarded a few lines below. The tree
        # inherits the engine's logging configuration so turning the record toggles off
        # there silences the whole check.
        engine._config = Config(
            logging=LoggingConfig(events=False, messages=False, particles=False, alerts=False)
        )
        try:
            for config in self.components:
                try:
                    config.create(engine)
                except Error as error:
                    if isinstance(error, ComponentCombinedError):
                        errors.extend(error.errors)
                    elif isinstance(error, ComponentError):
                        errors.append(error)
                    else:
                        errors.append(ComponentUnexpectedError(exception=trace(error)))
                except Exception as exception:
                    errors.append(ComponentUnexpectedError(exception=trace(exception)))

            # Cross-tree references were deferred during per-tree creation, validate them
            # now that every tree exists.
            errors.extend(collect_unresolved_reference_errors(engine.get_components()))
        finally:
            await engine.database.dispose()

        return errors

    def get_component(self, address: DynamicAddress) -> ComponentConfig | None:
        """Look up a component configuration anywhere in the tree."""
        names = address.names
        if not names:
            return None

        current = next((child for child in self.components if child.name == names[0]), None)
        if current is None:
            return None

        return current.get_component(DynamicAddress(".".join(names[1:]))) if names[1:] else current

    def get_components(
        self,
        address: AddressSelector | None = None,
    ) -> dict[Address, ComponentConfig]:
        """Return every component configuration in the tree, optionally filtered.

        Args:
            address: Optional selector restricting which addresses are returned, omit
                to return every component in the tree.

        Returns:
            Mapping from absolute address to component configuration.
        """
        configs: dict[Address, ComponentConfig] = {}

        def recurse(config: ComponentConfig, address: Address, selector: AddressSelector | None):
            if not selector or selector.matches(address, None):
                configs[address] = config

            for child in config.components:
                recurse(child, address / child.name, selector)

        for config in self.components:
            recurse(config, Address(f"@{config.name}"), address)

        return configs

    def get_component_class(self, address: DynamicAddress) -> type[Component] | None:
        """Look up the component class declared at `address`, anywhere in the tree."""
        config = self.get_component(address)
        if config is None:
            return None

        return config.cls


type ConfigSource[T: DataObject] = Path | Mapping[str, object] | T
"""Anything that can be turned into a configuration of type `T` via `ConfigMeta.read`."""
