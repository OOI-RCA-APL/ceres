import asyncio
import platform
import sys
import sysconfig
import traceback
from collections.abc import Callable, Coroutine, Sequence
from datetime import UTC, datetime, timedelta
from enum import StrEnum
from functools import cached_property
from hashlib import sha256
from pathlib import Path
from typing import TYPE_CHECKING, Annotated, Any, Literal, Self, Unpack, final, override

import anyio
from pydantic import Discriminator, Field, SerializeAsAny

from ceres.__internal__.core import EngineMetricsSampler
from ceres.__internal__.lazy import __lazy_imports__
from ceres.__internal__.mail import EngineMail
from ceres.__internal__.pending_exports import (
    PendingExport,
    drain_pending_exports,
    export_pending,
)
from ceres.__internal__.project import LoadedProject
from ceres.__internal__.server import Server
from ceres.__internal__.utilities.collections import uniq
from ceres.__internal__.utilities.typing import as_component_system
from ceres.address import Address, AddressSelector, DynamicAddress
from ceres.concurrency import cancel, concurrently, sleep
from ceres.config import Config, ConfigCheckType, ConfigSource, collect_unresolved_reference_errors
from ceres.data import DataObject, Name, PasswordHash, dump, simplify, to_json
from ceres.error import (
    ComponentCombinedError,
    ComponentError,
    ComponentUnexpectedError,
    ConfigError,
    Error,
    ExceptionInfo,
    ReloadConfigChangedError,
    ReloadConfigInvalidError,
    trace,
)
from ceres.event import AttachedEvent, StoppedEvent, StoppingEvent
from ceres.node import Node
from ceres.project import Project
from ceres.version import __version__

if TYPE_CHECKING:
    from ceres.__internal__.entity import BaseEntityManager
    from ceres.component import (
        Component,
        ComponentAccessLevel,
        ComponentFilter,
        ComponentFilterArgs,
        ComponentSystem,
    )
    from ceres.config import ServerConfig
    from ceres.entity import Entity

with __lazy_imports__(__name__):
    from ceres.database import Database, SQLiteDatabase
    from ceres.exporter import ExporterManager
    from ceres.job import JobManager
    from ceres.mount import Mount
    from ceres.pruner import PrunerManager
    from ceres.user import UserManager
    from ceres.user_invite import UserInviteManager
    from ceres.user_password_reset import UserPasswordResetManager
    from ceres.user_variable import UserVariableManager
    from ceres.workspace import WorkspaceEditManager, WorkspaceManager

__all__ = [
    "ComponentConnection",
    "ComponentMetricsHistory",
    "ComponentMetricsReading",
    "ComponentRunKind",
    "ComponentRuns",
    "Engine",
    "EngineBacklog",
    "EngineDisk",
    "EngineMetrics",
    "EngineMetricsHistory",
    "EngineMetricsSummary",
    "EngineSnapshot",
    "EngineSpread",
    "EngineTable",
    "EngineUsage",
    "ReloadChange",
    "ReloadComponentAction",
    "ReloadComponentChange",
    "ReloadDatabaseChange",
    "ReloadPlan",
    "ReloadServerChange",
    "ReloadSettingsChange",
]

# How long the engine keeps its metrics in memory, which the engine page draws live.
_METRICS_LIVE = timedelta(hours=1)

# uv's names for what `platform` and `sys` report differently.
_UV_MACHINES = {"arm64": "aarch64", "amd64": "x86_64"}
_UV_SYSTEMS = {"darwin": "macos", "win32": "windows"}


def _python_build() -> str:
    """Name the running interpreter as `uv python list` does, so the two can be compared."""
    variants = "".join(
        suffix
        for suffix, flag in (("+freethreaded", "Py_GIL_DISABLED"), ("+debug", "Py_DEBUG"))
        if sysconfig.get_config_var(flag)
    )
    system = _UV_SYSTEMS.get(sys.platform, sys.platform)
    machine = platform.machine().lower()
    libc = {"glibc": "gnu", "musl": "musl"}.get(platform.libc_ver()[0], "none")
    return "-".join(
        (
            sys.implementation.name,
            f"{platform.python_version()}{variants}",
            system,
            _UV_MACHINES.get(machine, machine),
            libc,
        )
    )


_PYTHON_BUILD = _python_build()


class ReloadDatabaseChange(DataObject):
    """Reconnect to the database the new configuration describes.

    Every component stops while the engine reconnects, and those running before start again.
    """

    type: Literal["database"] = "database"
    changed: list[str]
    """Dotted key paths under `database` that differ, never their values."""

    failure: ExceptionInfo | None = None
    """Why reconnecting failed, set only on an applied reload."""


class ReloadServerChange(DataObject):
    """Restart the HTTP server, which drops every open connection, the console's included."""

    type: Literal["server"] = "server"
    changed: list[str]
    """Dotted key paths under `server` that differ, never their values."""

    failure: ExceptionInfo | None = None
    """Why restarting failed, set only on an applied reload."""


class ReloadSettingsChange(DataObject):
    """Assign top-level settings outside the database, the server and the components, which
    apply without restarting anything."""

    type: Literal["settings"] = "settings"
    changed: list[str]
    """Dotted key paths that differ, such as `console.title`, never their values."""


class ReloadComponentAction(StrEnum):
    """What a reload does to one component."""

    CREATE = "create"
    """Build a component the configuration adds."""

    RECREATE = "recreate"
    """Stop the component and build it again from its new configuration."""

    REMOVE = "remove"
    """Stop and detach a component the configuration omits."""


class ReloadComponentChange(DataObject):
    """Create, recreate or remove one component."""

    type: Literal["component"] = "component"
    action: ReloadComponentAction
    address: Address

    changed: list[str] = Field(default_factory=list)
    """Dotted key paths of the component's own configuration that differ, its children
    excluded, for a component recreated because it changed."""

    referenced: Address | None = None
    """The changed component this one references, for a component recreated only to rebind
    that reference."""

    running: bool = False
    """Whether the component runs now. A recreated one that runs starts again afterward."""

    errors: list[SerializeAsAny[ComponentError]] = Field(default_factory=list)
    """Why building the component failed, set only on an applied reload."""


ReloadChange = Annotated[
    ReloadDatabaseChange | ReloadServerChange | ReloadSettingsChange | ReloadComponentChange,
    Discriminator("type"),
]
"""One change a reload makes, told apart by `type`."""


class ReloadPlan(DataObject):
    """What a reload changes, before it runs or as it ran.

    A dry run answers the plan unapplied. An applied reload answers the same plan with each
    change's failure filled in.
    """

    fingerprint: str | None
    """SHA-256 of the configuration file the plan was made from, or `None` for a configuration
    given as a mapping or an instance. A reload given a fingerprint refuses a changed file."""

    applied: bool
    """Whether the reload ran, `False` for a dry run."""

    changes: list[ReloadChange] = Field(default_factory=list)
    """Every change in the order the reload makes them, empty when nothing differs."""

    errors: list[SerializeAsAny[ComponentError]] = Field(default_factory=list)
    """References that do not resolve once every change has run."""

    @property
    def components(self) -> list[ReloadComponentChange]:
        """The component changes, in order."""
        return [change for change in self.changes if isinstance(change, ReloadComponentChange)]

    def find[T: ReloadDatabaseChange | ReloadServerChange | ReloadSettingsChange](
        self, kind: type[T]
    ) -> T | None:
        """Return the change of `kind`, a plan holding at most one of each."""
        return next((change for change in self.changes if isinstance(change, kind)), None)

    @property
    def failed(self) -> bool:
        """Whether any part of an applied reload failed."""
        if self.errors:
            return True

        for change in self.changes:
            match change:
                case ReloadDatabaseChange() | ReloadServerChange():
                    if change.failure is not None:
                        return True
                case ReloadComponentChange():
                    if change.errors:
                        return True
                case ReloadSettingsChange():
                    pass

        return False


def _changed_paths(old: Any, new: Any, prefix: str = "") -> list[str]:
    """List the dotted key paths at which two dumped configurations differ.

    A list or a scalar that differs counts as one change at its own path, since its items
    have no names to report.
    """
    if old == new:
        return []

    if not isinstance(old, dict) or not isinstance(new, dict):
        return [prefix]

    paths: list[str] = []
    for key in uniq([*old, *new]):
        path = f"{prefix}.{key}" if prefix else str(key)
        paths.extend(_changed_paths(old.get(key), new.get(key), path))

    return paths


class EngineBacklog(DataObject):
    """Records the database refused that the engine still holds, in memory and spooled."""

    records: int
    """Records held, in memory and in the spool."""

    memory_bytes: int
    """Encoded bytes held in memory."""

    spool_bytes: int
    """Encoded bytes spooled under `.ceres/backlog` and not yet written."""

    dropped: dict[str, int] = Field(default_factory=dict)
    """Records dropped to keep memory under `database.backlog.limit`, by class name, since the
    engine started."""

    corrupt: int = 0
    """Spooled lines skipped because they did not decode."""

    unreadable: int = 0
    """Spool files skipped because they could not be read."""


class EngineUsage(DataObject):
    """The CPU and memory a process or a whole machine uses."""

    cpu: float
    """Percent of the machine's whole CPU capacity, every core counted."""

    memory: int
    """Resident memory in bytes."""


class EngineDisk(DataObject):
    """The space on one disk holding the project, the database or an engine mount."""

    mount_point: str
    used: int
    """Bytes in use."""

    total: int
    """Bytes the disk holds."""


class EngineTable(DataObject):
    """One database table's size and estimated row count."""

    name: str
    bytes: int
    """Bytes on disk, indexes included."""

    rows: int | None
    """The planner's estimate, `None` before the table was first analyzed."""


class EngineMetrics(DataObject):
    """One measurement of every resource the engine uses."""

    timestamp: datetime
    process: EngineUsage
    """The engine's own process."""

    system: EngineUsage
    """The whole machine."""

    memory_total: int
    """The machine's memory in bytes."""

    database_size: int
    """The database's size in bytes."""

    database_server: EngineUsage | None
    """The PostgreSQL server's processes together, when they run on this machine."""

    disks: list[EngineDisk]

    tables: list[EngineTable] = Field(default_factory=list)
    """Each table's size and row estimate, largest first, on PostgreSQL only. The SQLite family
    can only measure tables by reading the whole file."""


class EngineSpread(DataObject):
    """The average and maximum of one reading over a stored period."""

    average: float
    maximum: float


class EngineMetricsSummary(DataObject):
    """The metrics of one stored period. Sizes and disk space are the period's last reading."""

    timestamp: datetime
    """The period's start."""

    measurements: int
    process_cpu: EngineSpread
    process_memory: EngineSpread
    system_cpu: EngineSpread
    system_memory: EngineSpread
    database_cpu: EngineSpread | None
    database_memory: EngineSpread | None
    memory_total: int
    database_size: int
    disks: list[EngineDisk]


class EngineMetricsHistory(DataObject):
    """The engine's metrics over a range: each measurement of the last hour kept in memory, and
    one summary per stored period before it."""

    live: list[EngineMetrics]
    stored: list[EngineMetricsSummary]


class ComponentRunKind(StrEnum):
    """What a component runs."""

    ROUTINE = "routine"
    JOB = "job"
    PROCEDURE = "procedure"


class ComponentRuns(DataObject):
    """The runs of one routine, job or procedure call that ended within a span of time.

    A routine counts a run each time its body returns or raises, a job each time a scheduled run
    ends with its retries, and a procedure each call through `ComponentSystem.call`.
    """

    kind: ComponentRunKind
    name: str
    count: int
    failures: int
    seconds: float
    """The runs' durations together."""

    longest: float
    """The longest run in seconds."""


class ComponentConnection(DataObject):
    """What one connection received within a span of time."""

    name: str
    bytes: int
    messages: int
    reconnects: int
    last_received: datetime | None
    """When the connection last received a message within the span, `None` when it did not."""


class ComponentMetricsReading(DataObject):
    """What one component's connections received and what it ran within a span starting at
    `timestamp`: one measurement interval when live, one stored period when stored."""

    timestamp: datetime
    connections: list[ComponentConnection]
    runs: list[ComponentRuns]


class ComponentMetricsHistory(DataObject):
    """One component's metrics over a range, shaped as `EngineMetricsHistory`. Spans in which
    the component did nothing are left out."""

    live: list[ComponentMetricsReading]
    stored: list[ComponentMetricsReading]


class EngineSnapshot(DataObject):
    """The engine's current state."""

    version: str
    """The running Ceres version."""

    python: str
    """The interpreter running the engine, named as uv names it, such as
    `cpython-3.14.0+freethreaded-macos-aarch64-none`."""

    started: datetime | None
    """When the engine started its components, `None` before it has."""

    metrics: EngineMetrics | None
    """The newest measurement, `None` before the first."""

    backlog: EngineBacklog | None
    """The write backlog, `None` before the engine writes or when it holds no backlog."""


@final
class Engine(Node):
    """Top-level container that owns the engine's components and the supporting infrastructure.

    The engine is the entry point for a Ceres process. It owns the `Database`, the optional HTTP
    `Server`, and the top-level components. It loads configuration, reconciles the running
    components with the desired configuration, and drives the lifecycle (start/stop) of
    everything beneath it.

    There is exactly one engine per Ceres process. Components reach it through
    `ComponentSystem.engine`.
    """

    __slots__ = (
        "_loaded",
        "_config",
        "_project",
        "_apply_lock",
        "_database",
        "_components",
        "_server",
        "_server_override",
        "_exports",
        "_started",
        "_metrics",
        "_measuring",
        "_started_at",
    )

    def __init__(self) -> None:
        super().__init__()

        # Rewrites the server section of every configuration applied, set through
        # `_override_server`.
        self._server_override: Callable[[ServerConfig], ServerConfig] | None = None
        self._loaded = False
        self._config = Config()
        self._project: Project | None = None
        # Serializes concurrent `_apply` invocations so configuration reloads can't interleave.
        self._apply_lock = asyncio.Lock()
        self._database = Database()
        self._components: dict[Name, ComponentSystem] = {}
        self._server: Server | None = None
        # Exports of loaded records, each removing itself when done, so it holds only those
        # still running.
        self._exports: set[asyncio.Task[None]] = set()
        # Set once the enabled components have started. The server answers before then, and an
        # export of loaded records waits for it so it finds every exporter.
        self._started = asyncio.Event()
        # Built for the metrics settings in force and rebuilt when a reload changes them.
        self._metrics: EngineMetricsSampler | None = None
        self._measuring: asyncio.Task[None] | None = None
        self._started_at: datetime | None = None

    @property
    @override
    def __container__(self) -> None:
        return None

    @property
    @override
    def address(self) -> Address:
        """The synthetic address used for the engine itself, always `Address.engine()`."""
        return Address.engine()

    @property
    @override
    def engine(self) -> Self:
        """Return this engine instance, satisfying the `Node.engine` interface."""
        return self

    @property
    def server(self) -> Server | None:
        """The currently running HTTP server, or `None` if no server is active."""
        return self._server

    @property
    @override
    def database(self) -> Database:
        """Return the engine's database instance."""
        return self._database

    @property
    @override
    def config(self) -> Config:
        """The configuration most recently applied to the engine."""
        return self._config

    @cached_property
    def users(self) -> UserManager:
        """Manager for user accounts."""
        return UserManager(self)

    @property
    def mail(self) -> EngineMail | None:
        """The account mail sent through the configured mail server, `None` without `email`.

        Built per use so it always follows the configuration in force.
        """
        email, console = self._config.email, self._config.console
        if email is None or console.url is None:
            return None

        return EngineMail(email, console.url, console.title or "Ceres")

    @cached_property
    def user_variables(self) -> UserVariableManager:
        """Manager for each user's own variables, such as the console's open workspaces."""
        return UserVariableManager(self)

    @cached_property
    def user_invites(self) -> UserInviteManager:
        """Manager for invites that let new users set their own password."""
        return UserInviteManager(self)

    @cached_property
    def user_password_resets(self) -> UserPasswordResetManager:
        """Manager for links that let users replace a forgotten password."""
        return UserPasswordResetManager(self)

    @cached_property
    def workspaces(self) -> WorkspaceManager:
        """Manager for workspaces."""
        return WorkspaceManager(self)

    @cached_property
    def workspace_edits(self) -> WorkspaceEditManager:
        """Manager for in-progress workspace edits."""
        return WorkspaceEditManager(self)

    @cached_property
    def pruners(self) -> PrunerManager:
        """Manager for the engine's pruners, which delete from every record unless their
        `where` names an address."""
        return PrunerManager(self)

    @cached_property
    def jobs(self) -> JobManager:
        """Manager for the engine's jobs, each calling the component it names."""
        return JobManager(self)

    @cached_property
    def exporters(self) -> ExporterManager:
        """Manager for the engine's exporters, which export every record unless their `where`
        names an address, into mounts of `server.files.mounts`."""
        return ExporterManager(self)

    @override
    def get_mount(self, name: Name, /) -> Mount | None:
        """Return the engine mount `server.files.mounts` lists under `name`, its path resolved
        against the project directory, or `None` when it lists none."""
        setting = self.config.server.files.mounts.get(name)
        if setting is None:
            return None

        base = self._project.directory.path if self._project is not None else Path.cwd()
        return Mount(
            base / setting["path"],
            access=setting["access"],
            layout=setting["layout"],
            zone=setting["zone"],
        )

    def __manager__(self, Entity: type[Entity], /) -> BaseEntityManager:
        """Return the entity manager bound to this engine for the given `Entity` type."""
        from ceres.__internal__.entity import get_entity_manager

        return get_entity_manager(self, Entity)

    @property
    def config_path(self) -> Path | None:
        """Filesystem path the current configuration was loaded from, if any."""
        return None if self._project is None else self._project.config_path

    @property
    def project(self) -> Project | None:
        """The project of the configuration file loaded, or `None` for a configuration given
        as a mapping or an instance."""
        return self._project

    @property
    def default_tags(self) -> list[str]:
        """Tags from the top-level configuration, inherited by every component."""
        return self._config.tags

    @property
    def default_access(self) -> ComponentAccessLevel | None:
        """Config-level default access for components with none declared, or `None`."""
        return self._config.access

    @override
    async def __run__(self) -> None:
        await self._apply(self.config_path, self.config)

        await self.__node_sync__()

        # Hydrate every component's persisted state, then start each top-level component
        # that is enabled.
        await self.database.ready()
        for component in self.get_components():
            await component.system.__node_sync__()

        for system in list(self._components.values()):
            if system.enabled:
                system.start(all_enabled=True)

        self._started.set()
        self._started_at = datetime.now(UTC)
        self._measuring = asyncio.create_task(self.__measure())
        if self._project is not None:
            self.__export(drain_pending_exports(self, self._project.state_directory))

        try:
            await concurrently(
                super().__run__(),
                self.pruners.__run__(),
                self.jobs.__run__(),
                self.exporters.__run__(),
            )
        finally:
            if self.stopping:
                self.log.info("Exit signal received, stopping.")

    @override
    def __stopping__(self) -> None:
        self.events.emit(StoppingEvent)

    @override
    async def __stop__(self) -> None:
        self._started.clear()
        self._started_at = None
        if self._measuring is not None:
            await cancel(self._measuring)
            self._measuring = None

        for task in list(self._exports):
            task.cancel()

        await self._stop_server()
        for system in list(self._components.values()):
            await system.stop()

    @override
    async def __post_stop__(self) -> None:
        await super().__post_stop__()
        self.events.emit(StoppedEvent)
        await self.flush()
        self._persist_backlog()
        await self._database.dispose()

        self.log.info("Stopped.")

    @override
    def get_component(self, address: str | DynamicAddress | None = None) -> Component | None:
        """Look up a component by address anywhere in the component tree.

        Args:
            address: An address string or `DynamicAddress`. `None` or an empty value
                returns `None`, there is no default component.

        Returns:
            The matching component, or `None` if nothing matches.
        """
        if address is None or not str(address):
            return None

        names = DynamicAddress(address).names
        if not names:
            return None

        top = self._components.get(names[0])
        if top is None:
            return None

        if len(names) == 1:
            return top.component

        return top.get_component(".".join(names[1:]))

    def export_loaded(self, entries: Sequence[PendingExport]) -> None:
        """Merge records a load wrote into the files of every exporter that exports them,
        without waiting for the runs.
        """
        self.__export(self.__export_started(entries))

    async def __export_started(self, entries: Sequence[PendingExport]) -> None:
        await self._started.wait()
        await export_pending(self, entries)

    def __export(self, exporting: Coroutine[Any, Any, None]) -> None:
        task = asyncio.create_task(exporting)
        self._exports.add(task)
        task.add_done_callback(self._exports.discard)

    async def __measure(self) -> None:
        """Measure the resources the engine uses every `engine.metrics.every` until it stops."""
        built: tuple[timedelta, timedelta, timedelta] | None = None
        failing = False
        while True:
            settings = self.config.engine.metrics
            wanted = (settings.every, settings.stored_every, settings.keep)
            if self._metrics is None or built != wanted:
                self._metrics = EngineMetricsSampler(
                    self.__measured_paths(), _METRICS_LIVE, settings.stored_every, settings.keep
                )
                built = wanted

            try:
                counters = [
                    (str(component.system.address), component.system.metrics)
                    for component in self.get_components()
                ]
                await self._metrics.measure(self.database._store(), counters)
            except Exception as error:
                # The database refuses metrics for as long as it refuses records, so a failure
                # logs once rather than at every measurement.
                if not failing:
                    self.log.warning(f"Measuring the engine's resources failed: {error}")

                failing = True
            else:
                failing = False

            await sleep(settings.every)

    def __measured_paths(self) -> list[Path]:
        """The paths whose disks the engine's metrics report: the project, the database file and
        every engine mount."""
        paths: list[Path] = []
        directory = None if self._project is None else self._project.directory.path
        if directory is not None:
            paths.append(directory)

        if isinstance(self._database, SQLiteDatabase):
            paths.append(self._database.path)

        for setting in self.config.server.files.mounts.values():
            path = setting.get("path")
            if path:
                paths.append(Path(path) if directory is None else directory / path)

        return paths

    @override
    def get_components(
        self,
        filter: ComponentFilter | AddressSelector | None = None,
        /,
        *,
        inclusive: bool = False,
        **kwargs: Unpack[ComponentFilterArgs],
    ) -> list[Component]:
        """Walk every top-level component tree and return components matching the given filter.

        Args:
            filter: A `ComponentFilter` or `AddressSelector` to apply, or `None` to skip
                positional filtering.
            inclusive: Accepted for interface compatibility with `ComponentSystem.get_components`,
                the engine always includes every top-level component regardless.
            **kwargs: Additional filter overrides forwarded as `ComponentFilterArgs`.

        Returns:
            A list of matching components, or an empty list when the engine has no components.
        """
        components: list[Component] = []
        for system in self._components.values():
            components.extend(system.get_components(filter, inclusive=True, **kwargs))

        return components

    def attach(
        self,
        component: Component | ComponentSystem,
        /,
        name: Name | None = None,
    ) -> Component | None:
        """Attach a component as a top-level component of the engine.

        Args:
            component: The component or component system to attach.
            name: Optional name to assign to the component before attaching it.

        Returns:
            The previously attached top-level component with the same name if one was
            replaced, otherwise `None`.
        """
        system = as_component_system(component)
        assert system is not None

        if name is not None:
            system.name = name

        previous = self._components.get(system.name)
        if previous is system:
            return None

        if previous is not None:
            previous.detach()

        system.detach()
        self._components[system.name] = system
        if system.container is not self:
            system.container = self
            system.events.emit(AttachedEvent)

        return previous.component if previous is not None else None

    def detach(self, component: Component | ComponentSystem, /) -> None:
        """Remove a top-level component from the engine."""
        system = as_component_system(component)
        assert system is not None

        # A system that still points at this engine hasn't gone through `ComponentSystem.detach`
        # yet, route through it so the system's container is cleared too. That re-enters here
        # with the container already cleared, which falls through to the removal below.
        if system.container is self:
            system.detach()
            return

        # Match by identity rather than name so a component renamed while attached still has
        # its old registration removed.
        for name, current in list(self._components.items()):
            if current is system:
                del self._components[name]

    def _sync_component_order(self, config: Config) -> None:
        """Reorder the top-level registry to match the order of the configuration.

        A recreated component registers again at the end, so without this a reload would move
        every recreated component after the ones left alone. Components the configuration names
        come first in its order, any others follow in their existing order.
        """
        configured = [entry.name for entry in config.components]
        order = {name: self._components[name] for name in configured if name in self._components}
        for name, system in self._components.items():
            if name not in order:
                order[name] = system

        self._components.clear()
        self._components.update(order)

    async def load(
        self,
        source: ConfigSource[Config],
        *,
        checks: Sequence[ConfigCheckType] = ConfigCheckType.all(),
        silent: bool = False,
    ) -> Config:
        """Load and apply a configuration from the given source.

        Args:
            source: Path to a configuration file, or a `Config` instance, or any other
                `ConfigSource[Config]`.
            checks: Configuration checks to run during loading.
            silent: When `True`, suppress informational logging.

        Returns:
            The fully resolved `Config` that was applied.
        """
        config = await Config.load(source, checks=self._served_checks(checks))

        if not silent:
            if isinstance(source, Path):
                self.log.info(f"Loading configuration from '{source}'.")
            else:
                self.log.info("Loading provided configuration.")

        await self._apply(source if isinstance(source, Path) else None, config, silent=silent)
        return config

    def snapshot(self) -> EngineSnapshot:
        """The engine's current state."""
        status = self._backlog_status()
        backlog = (
            None
            if status is None
            else EngineBacklog(
                records=status.records,
                memory_bytes=status.memory_bytes,
                spool_bytes=status.spool_bytes,
                dropped=dict(status.dropped),
                corrupt=status.corrupt,
                unreadable=status.unreadable,
            )
        )
        latest = None if self._metrics is None else self._metrics.latest()
        return EngineSnapshot(
            version=__version__,
            python=_PYTHON_BUILD,
            started=self._started_at,
            metrics=None if latest is None else EngineMetrics(**latest),
            backlog=backlog,
        )

    async def metrics(
        self, after: datetime | None = None, before: datetime | None = None
    ) -> EngineMetricsHistory:
        """The engine's metrics from `after` to `before`, both open when `None`.

        Measurements of the last hour come from memory, and stored summaries cover the time
        before the oldest of them.
        """
        live = [] if self._metrics is None else self._metrics.recent(after)
        live = [EngineMetrics(**metrics) for metrics in live]
        if before is not None:
            live = [metrics for metrics in live if metrics.timestamp < before]

        oldest = live[0].timestamp if live else before
        stored = await EngineMetricsSampler.stored(
            self.database._store(), after or datetime.fromtimestamp(0, UTC)
        )
        summaries = [EngineMetricsSummary(**summary) for summary in stored]
        return EngineMetricsHistory(
            live=live,
            stored=[
                summary for summary in summaries if oldest is None or summary.timestamp < oldest
            ],
        )

    async def component_metrics(
        self, address: Address, after: datetime | None = None, before: datetime | None = None
    ) -> ComponentMetricsHistory:
        """The metrics of the component at `address` from `after` to `before`, both open when
        `None`, split between memory and storage as `metrics` splits them."""
        key = str(address)
        live = [] if self._metrics is None else self._metrics.component_recent(key, after)
        live = [ComponentMetricsReading(**reading) for reading in live]
        if before is not None:
            live = [reading for reading in live if reading.timestamp < before]

        # The live window's start, not the component's first reading, bounds storage because
        # readings in which the component did nothing are left out.
        oldest = before if self._metrics is None else (self._metrics.oldest() or before)
        stored = await EngineMetricsSampler.component_stored(
            self.database._store(), key, after or datetime.fromtimestamp(0, UTC)
        )
        readings = [ComponentMetricsReading(**reading) for reading in stored]
        return ComponentMetricsHistory(
            live=live,
            stored=[
                reading for reading in readings if oldest is None or reading.timestamp < oldest
            ],
        )

    async def reload(
        self,
        *,
        checks: Sequence[ConfigCheckType] = ConfigCheckType.all(),
        silent: bool = False,
        dry_run: bool = False,
        fingerprint: str | None = None,
    ) -> ReloadPlan:
        """Re-load the current configuration from disk, falling back to the in-memory copy.

        Args:
            checks: Configuration checks to run during loading.
            silent: When `True`, suppress informational logging.
            dry_run: When `True`, answer the plan without changing anything.
            fingerprint: The `ReloadPlan.fingerprint` of a reviewed plan. The reload refuses
                a file that no longer matches it.

        Returns:
            The plan, with each change's failure filled in when applied.

        Raises:
            ReloadConfigInvalidError: If the configuration file fails validation. Wrap
                the underlying `ConfigError` so callers can distinguish reload-time
                validation problems from other errors.
            ReloadConfigChangedError: If `fingerprint` names another version of the file.
        """
        source: Path | Config = self.config
        current: str | None = None
        if self.config_path is not None:
            source = self.config_path
            try:
                current = sha256(self.config_path.read_bytes()).hexdigest()
            except OSError:
                # Loading reports the unreadable file in its own words.
                current = None

        if fingerprint is not None and fingerprint != current:
            raise ReloadConfigChangedError(expected=fingerprint, actual=current)

        if not silent and not dry_run:
            if self.config_path is not None:
                self.log.info(f"Reloading configuration from '{self.config_path}'.")
            else:
                self.log.info("Reloading current configuration.")

        try:
            config = await Config.load(source, checks=self._served_checks(checks))
        except Error as error:
            if not isinstance(error, ConfigError):
                raise

            raise ReloadConfigInvalidError(error=error)

        if dry_run:
            async with self._apply_lock:
                return self._plan(self._served(config), current)

        return await self._apply(
            source if isinstance(source, Path) else None,
            config,
            silent=silent,
            fingerprint=current,
        )

    def _override_server(self, override: Callable[[ServerConfig], ServerConfig]) -> None:
        """Rewrite the server section of every configuration loaded from now on, before the
        server binds, the way a development run swaps in its own listener.

        Loading then skips the server check, the configured listeners not being the ones
        served.
        """
        self._server_override = override

    def _served_checks(self, checks: Sequence[ConfigCheckType]) -> Sequence[ConfigCheckType]:
        """Answer `checks` without the mail check, which would let a mail outage stop the
        engine, and without the server check when the configured listeners are overridden
        rather than served."""
        skipped = {ConfigCheckType.EMAIL}
        if self._server_override is not None:
            skipped.add(ConfigCheckType.SERVER)

        return tuple(check for check in checks if check not in skipped)

    async def hash_password(self, password: str) -> PasswordHash:
        """Hash a plaintext password using the engine's database password hasher."""
        return await self._database.hash_password(password)

    async def verify_password(self, password: str, hash: PasswordHash) -> bool:
        """Verify a plaintext password against a previously stored hash."""
        return await self._database.verify_password(password, hash)

    async def _prepare_database(self) -> None:
        """Bring the database schema current before components are created or servers start.

        An empty database has all migrations applied, an existing one must already be current.

        Raises:
            DatabaseVersionError: If the database has pending or unknown migrations.
        """
        if not await self.database.initialized():
            self.log.info("Database appears empty, running migrations.")
            try:
                await self.database.migrate()
                self.log.info("Database migrated successfully.")
            except Error:
                self.log.error("Database migration failed.")
                raise
        else:
            await self.database.assert_schema_current()

    def _create_server(self) -> Server | None:
        if self.config_path is None:
            self.log.error("Cannot create server without configuration path.")
            return None

        return Server(self, LoadedProject(self.config_path, self.config), self.config.server)

    async def _start_server(self) -> Server | None:
        if self._server is None:
            self._server = self._create_server()

        if self._server is not None and not self._server.running:
            self.log.info("Starting HTTP server.")
            self._server.start(on_exception=self._on_server_exception)

            # Give the server a moment to bind so the bind address can be logged. If it isn't
            # ready within a second we move on, the server will eventually log on its own.
            with anyio.move_on_after(1):
                while self._server.cli_bind is None:
                    await sleep(0.01)

            if self._server.cli_bind:
                self.log.info(f"HTTP CLI server listening on {self._server.cli_bind}.")
            for listener in self._server.listeners:
                self.log.info(listener)

            # The code itself stays out of the log, which the database stores.
            if (
                self._server.config.authentication is not None
                and await self.users.where().first() is None
            ):
                self.log.info(
                    "No user exists yet. Open the web console to create the first account, "
                    "or from another machine use the link `ceres console url` prints."
                )

        return self._server

    async def _stop_server(self) -> None:
        if self._server is not None:
            self.log.info("Stopping HTTP server.")
            await self._server.stop()
            self._server = None
            self.log.info("HTTP server stopped.")

    def _on_server_exception(self, server: Server, exception: BaseException) -> None:
        self.log.error(f"An exception occurred while running server: {exception}")

    async def _apply(
        self,
        config_path: Path | None,
        config: Config,
        *,
        silent: bool = False,
        fingerprint: str | None = None,
    ) -> ReloadPlan:
        # Hold the apply lock so two configuration loads can't race and leave the tree in an
        # inconsistent state.
        async with self._apply_lock:
            config = self._served(config)
            # Planned before the new configuration is assigned, since settings compare against
            # the one applied before.
            plan = self._plan(config, fingerprint)
            plan.applied = True

            self._project = None if config_path is None else Project(config_path)
            previous, self._config = self._config, config
            self._sync_maintenance(previous, config)

            # Snapshot which components are currently running, we'll restart them at the end.
            running = [component.system.address for component in self.get_components(running=True)]

            reloading = self._loaded

            verb = "reload" if reloading else "load"

            database = plan.find(ReloadDatabaseChange)
            server = plan.find(ReloadServerChange)
            components = plan.components
            if database is None and server is None and not components:
                if not reloading:
                    # A first load whose configuration matches the current state still needs
                    # the database brought current before anything runs against it.
                    await self._prepare_database()

                if not silent:
                    if plan.changes:
                        self.log.info("Settings assigned in place.")
                    else:
                        self.log.info("Configuration appears up-to-date.")

                self._loaded = True
                return plan

            if not silent:
                self.log.debug("Changes pending: " + to_json(plan.changes))

            if database is not None:
                if not silent:
                    self.log.info(f"Database configuration will be {verb}ed.")
                try:
                    for system in list(self._components.values()):
                        await system.stop()

                    await self._database.dispose()
                    self._database = Database(config.database)
                    if not silent:
                        self.log.info(f"Database configuration {verb}ed successfully.")
                except Exception as exception:
                    database.failure = trace(exception)
                    self.log.error(
                        f"An issue occurred while reloading the database: {traceback.format_exc()}"
                    )

            # Bring the database current before creating components or starting the server, so
            # a version mismatch aborts the load before anything binds or constructs.
            if not reloading or database is not None:
                await self._prepare_database()

            if components:
                if not silent:
                    self.log.info(f"Component configurations will be {verb}ed.")

                try:
                    plan.errors.extend(
                        await self._execute_component_changes(
                            config,
                            components,
                            silent=silent,
                            strict=not reloading,
                        )
                    )

                    if not silent:
                        self.log.info(f"Component configurations {verb}ed successfully.")
                except Exception as exception:
                    # A component that cannot be created fails the initial load outright, while
                    # a reload records the failure and keeps the running engine alive.
                    if not reloading:
                        raise

                    plan.errors.append(ComponentUnexpectedError(exception=trace(exception)))
                    self.log.error(
                        f"An issue occurred while {verb}ing components: {traceback.format_exc()}"
                    )

            # The server starts after the component tree exists so nothing binds a port until
            # the components have been created and validated.
            if server is not None:
                if not silent:
                    self.log.info(f"Server configuration will be {verb}ed.")

                authentication = config.server.authentication
                if authentication is not None and authentication.allow_impersonate:
                    self.log.warning(
                        "Impersonation is enabled. Any administrator can take on any other "
                        "user's identity without their password. This belongs in development, "
                        "turn off server.authentication.allow_impersonate in production."
                    )

                if authentication is not None and len(authentication.secret) < 32:
                    self.log.warning(
                        "The authentication secret is shorter than 32 characters. It signs "
                        "every session token, and a short secret can be brute-forced offline "
                        "from any captured token. Use a long random value in production."
                    )

                try:
                    await self._stop_server()
                    await self._start_server()
                    if not silent:
                        self.log.info(f"Server configuration {verb}ed successfully.")
                except Exception as exception:
                    server.failure = trace(exception)
                    self.log.error(
                        f"An issue occurred while {verb}ing the server: {traceback.format_exc()}"
                    )

            # Synchronize each component's configuration in place. Components whose configuration
            # only changed in non-structural ways (those that don't require a recreate) pick up
            # the new values here.
            for component in self.get_components():
                component_config = config.get_component(component.system.address)
                if component_config is not None and component.system.config != component_config:
                    self.log.info(
                        f"Assigning new configuration in-place for '{component.system.address}'."
                    )
                    component.system.config = component_config

                component.system.sync_child_order()

            self._sync_component_order(config)

            # Restart everything that was previously running. Newly created components that are
            # marked enabled will be started by their parent or by the top-level start cascade.
            for address in running:
                component = self.get_component(address)
                if component is not None:
                    component.system.start()

            self._loaded = True

        if not silent:
            self.log.info(f"{verb.capitalize()} completed.")

        return plan

    def _sync_maintenance(self, previous: Config, config: Config) -> None:
        """Move the engine's pruners and jobs from what `previous` declares to what `config`
        declares, leaving unchanged ones scheduled and ones added in code alone."""
        for pruner in previous.pruners:
            if pruner not in config.pruners:
                self.pruners.remove(pruner.name)

        for pruner in config.pruners:
            if self.pruners.get(pruner.name) != pruner:
                self.pruners.remove(pruner.name)
                self.pruners.add(pruner)

        for job in previous.jobs:
            if job not in config.jobs:
                self.jobs.remove(job.name)

        for job in config.jobs:
            if self.jobs.get(job.name) != job:
                self.jobs.remove(job.name)
                self.jobs.add(job)

        for exporter in previous.exporters:
            if exporter not in config.exporters:
                self.exporters.remove(exporter.name)

        for exporter in config.exporters:
            if self.exporters.get(exporter.name) != exporter:
                self.exporters.remove(exporter.name)
                self.exporters.add(exporter)

    def _served(self, config: Config) -> Config:
        """Rewrite the server section of `config` with the development override, if any."""
        if self._server_override is not None:
            config.server = self._server_override(config.server)

        return config

    def _plan(self, config: Config, fingerprint: str | None) -> ReloadPlan:
        """Work out what applying `config` changes, without changing anything.

        Its changes come in the order `_apply` makes them: settings, the database, the
        components, then the server.
        """
        changes: list[ReloadChange] = []

        # Compared in their JSON form, which the Rust-backed sections also take.
        outside = {"components", "database", "server"}
        settings = _changed_paths(
            simplify(self._config, exclude=outside), simplify(config, exclude=outside)
        )
        if settings:
            changes.append(ReloadSettingsChange(changed=settings))

        if self._database.config != config.database:
            changes.append(
                ReloadDatabaseChange(
                    changed=_changed_paths(
                        simplify(self._database.config), simplify(config.database), "database"
                    )
                )
            )

        names = uniq([*self._components.keys(), *(entry.name for entry in config.components)])
        for name in names:
            changes.extend(self._plan_component(config, Address(f"@{name}")))

        if self._server is None or self._server.config != config.server:
            previous = self._config.server if self._server is None else self._server.config
            changes.append(
                ReloadServerChange(
                    changed=_changed_paths(simplify(previous), simplify(config.server), "server")
                )
            )

        return ReloadPlan(fingerprint=fingerprint, applied=False, changes=changes)

    def _plan_component(self, config: Config, address: Address) -> list[ReloadComponentChange]:
        component = self.get_component(address)
        config_entry = config.get_component(address)

        match (component, config_entry):
            case (None, None):
                return []
            case (None, config_entry):
                return [ReloadComponentChange(action=ReloadComponentAction.CREATE, address=address)]
            case (component, None):
                return [
                    ReloadComponentChange(
                        action=ReloadComponentAction.REMOVE,
                        address=address,
                        running=component.system.running,
                    )
                ]
            case (component, config_entry):
                pass

        # Compare configurations excluding the children, structural differences in the subtree
        # are handled per-child below.
        exclude = {"components"}
        old = (
            {}
            if component.system.config is None
            else dump(component.system.config, exclude=exclude)
        )
        new = dump(config_entry, exclude=exclude)

        if old != new:
            changes = [
                ReloadComponentChange(
                    action=ReloadComponentAction.RECREATE,
                    address=address,
                    changed=_changed_paths(old, new),
                    running=component.system.running,
                )
            ]

            # Anything that holds a reference to a changed component is recreated too, so the
            # reference rebinds to the new instance, unless it sits in the recreated subtree.
            for referencer in component.system.get_referencing_components(recursive=True):
                if not address.contains(referencer.system.address):
                    changes.append(
                        ReloadComponentChange(
                            action=ReloadComponentAction.RECREATE,
                            address=referencer.system.address,
                            referenced=address,
                            running=referencer.system.running,
                        )
                    )

            return changes

        # Recurse over the union of present children and configured children so we catch both
        # additions and removals.
        changes: list[ReloadComponentChange] = []
        children = uniq(
            [child.address for child in component.system.children]
            + [component.system.address / child.name for child in config_entry.components]
        )

        for child in children:
            changes.extend(self._plan_component(config, child))

        return changes

    async def _execute_component_changes(
        self,
        config: Config,
        changes: Sequence[ReloadComponentChange],
        *,
        silent: bool = False,
        strict: bool = False,
    ) -> list[ComponentError]:
        """Make each component change, recording on it why building failed.

        Returns:
            The references that do not resolve once every change has run.

        Raises:
            ComponentCombinedError: If `strict` and any component or reference failed.
        """
        created_components: list[Component] = []
        for change in changes:
            parent_address = change.address.parent
            if parent_address is None:
                container: ComponentSystem | Engine = self
            else:
                # A top-level change's parent address resolves to no component, so it falls
                # back to the engine, which is where top-level components attach.
                parent = self.get_component(parent_address)
                container = parent.system if parent is not None else self

            component = self.get_component(change.address)
            config_entry = config.get_component(change.address)

            match change.action:
                case ReloadComponentAction.CREATE | ReloadComponentAction.RECREATE:
                    creating = change.action == ReloadComponentAction.CREATE
                    if not silent:
                        self.log.info(
                            f"{'Creating' if creating else 'Recreating'} '{change.address}'."
                        )

                    if config_entry is None:
                        if not silent:
                            self.log.warning(
                                f"Component at '{change.address}' not found in configuration. "
                                "Skipping."
                            )

                        continue

                    if component is not None:
                        if creating:
                            if not silent:
                                self.log.warning(
                                    f"Component at '{change.address}' already exists. Skipping."
                                )

                            continue

                        if not silent:
                            self.log.info(f"Stopping '{change.address}'.")

                        await component.system.stop()
                        component.system.detach()

                    try:
                        component = config_entry.create(container)
                        created_components.append(component)
                        for current in component.system.get_components(inclusive=True):
                            if not silent:
                                self.log.info(
                                    f"{'Created' if creating else 'Recreated'} "
                                    f"'{current.system.address}' as instance of {type(current)}."
                                )
                    except Error as error:
                        change.errors = self._unwrap_component_errors(error)
                        if not silent:
                            self.log.error(
                                f"Failed to {change.action} '{change.address}'. "
                                f"Errors: {to_json(change.errors, indent=2)}"
                            )
                case ReloadComponentAction.REMOVE:
                    if component is not None:
                        if not silent:
                            self.log.info(f"Stopping '{change.address}'.")

                        await component.system.stop()
                        component.system.detach()

                        if not silent:
                            self.log.info(f"Removed '{change.address}'.")
                    elif not silent:
                        self.log.warning(
                            f"Component at {change.address} does not exist to remove. Skipping."
                        )

        reference_errors: list[ComponentError] = []
        if created_components:
            # Cross-tree references were deferred while their target tree might not exist yet,
            # validate them now that every change in this apply has run.
            reference_targets = [
                descendant
                for component in created_components
                for descendant in component.system.get_components(inclusive=True)
            ]
            reference_errors = collect_unresolved_reference_errors(reference_targets)
            if reference_errors and not silent:
                self.log.error(
                    f"Unresolved cross-tree references found. Errors: "
                    f"{to_json(reference_errors, indent=2)}"
                )

        if strict:
            errors = [error for change in changes for error in change.errors]
            errors.extend(reference_errors)
            if errors:
                raise ComponentCombinedError(errors=errors)

        return reference_errors

    @staticmethod
    def _unwrap_component_errors(error: Error) -> list[ComponentError]:
        """Flatten `error` into a list of component errors, wrapping unexpected kinds."""
        if isinstance(error, ComponentCombinedError):
            return list(error.errors)

        return [ComponentUnexpectedError(exception=trace(error))]
