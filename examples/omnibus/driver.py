"""Omnibus driver example demonstrating most Ceres component features.

This example simulates an autonomous submarine with two instrument connections
(navigation and environment), showing how a single driver component can parse
multiple data formats, react to events, run background tasks, expose an API,
send commands, and write data to files.
"""

from datetime import timedelta
from random import random
from re import compile
from tempfile import NamedTemporaryFile
from typing import Annotated, Literal, override

from ceres import (
    BinaryParticle,
    Bound,
    CancelledError,
    Component,
    Connection,
    Event,
    FileOutput,
    Level,
    Message,
    Mount,
    ParseFailed,
    ParticleData,
    GroupedRegexParticle,
    SplitByChunk,
    SplitByLine,
    StreamingOutput,
    Unit,
    action,
    listener,
    query,
    routine,
    sieve,
    utc,
)
from ceres.concurrency import sleep
from ceres.data import DataObject, Field, Float32, Number, PositiveTimeDelta, UInt8
from ceres.event import ConnectedEvent, DisconnectedEvent, ParticleEvent
from ceres.rtsp import rtsp


# `ParticleData` defines the structured fields extracted from raw instrument
# messages. Each field uses the `Number` type, which accepts any numeric value
# and prefers `int` when the value is integer-valued, falling back to `float`.
# `Unit` records the unit a field is measured in, which the console shows beside
# the field and on chart axes and meters.


class NavigationData(ParticleData):
    latitude: Annotated[Number, Unit("deg")]
    longitude: Annotated[Number, Unit("deg")]
    depth: Annotated[Number, Unit("m")]
    heading: Annotated[Number, Unit("deg")]
    speed: Annotated[Number, Unit("kn")]


class EnvironmentData(ParticleData):
    temperature: Annotated[Number, Unit("°C")]
    salinity: Annotated[Number, Unit("PSU")]
    pressure: Annotated[Number, Unit("dbar")]
    dissolved_oxygen: Annotated[Number, Unit("mL/L")]


# Binary fields use packed types such as `Float32` and `UInt8`, read in
# declaration order, little-endian unless told otherwise.


class PowerData(ParticleData):
    voltage: Annotated[Float32, Unit("V")]
    current: Annotated[Float32, Unit("A")]
    charge: Annotated[UInt8, Unit("%")]


# `GroupedRegexParticle` connects a regex pattern to a `ParticleData` class.
# Named capture groups in the regex are automatically matched to `ParticleData`
# fields and coerced to the declared types. The `type` literal is a discriminator used
# to identify the particle type in the database and API.


class NavigationParticle(GroupedRegexParticle[NavigationData]):
    type: Literal["sub/navigation"] = "sub/navigation"

    # Matches lines like: NAV 47.606200 -122.332100 50.0 90.0 2.50
    regex = compile(
        rb"NAV\s+"
        rb"(?P<latitude>-?\d+\.\d+)\s+"
        rb"(?P<longitude>-?\d+\.\d+)\s+"
        rb"(?P<depth>-?\d+(?:\.\d+)?)\s+"
        rb"(?P<heading>\d+(?:\.\d+)?)\s+"
        rb"(?P<speed>\d+(?:\.\d+)?)"
    )


class EnvironmentParticle(GroupedRegexParticle[EnvironmentData]):
    type: Literal["sub/environment"] = "sub/environment"

    # Matches CSV lines like: 7.50,34.000,50.7,6.00
    regex = compile(
        rb"(?P<temperature>-?\d+(?:\.\d+)?),"
        rb"(?P<salinity>\d+(?:\.\d+)?),"
        rb"(?P<pressure>\d+(?:\.\d+)?),"
        rb"(?P<dissolved_oxygen>\d+(?:\.\d+)?)"
    )


class PowerParticle(BinaryParticle[PowerData]):
    type: Literal["sub/power"] = "sub/power"


# `DataObject` subclasses are used for structured configuration that can be set
# in `ceres.yaml`. Ceres automatically converts kebab-case YAML keys to
# snake_case Python attributes.


class DepthLimits(DataObject):
    warning: float = 400.0
    critical: float = 450.0


class TemperatureLimits(DataObject):
    low: float = 0.0
    high: float = 25.0


class SubmarineStatus(DataObject):
    navigation_connected: bool = False
    environment_connected: bool = False
    latest_depth: float | None = None
    latest_temperature: float | None = None
    latest_heading: float | None = None
    latest_speed: float | None = None


class Waypoint(DataObject):
    """A position to steer through on a route."""

    latitude: float = Field(ge=-90, le=90)
    """Degrees north, negative for south."""

    longitude: float = Field(ge=-180, le=180)
    """Degrees east, negative for west."""

    hold_seconds: int = Field(default=0, ge=0)
    """How long to hold position on arrival."""


# A custom event, emitted through `self.system.events` and seen by listeners and
# the console's event stream like any standard one.


class NavigationCommandEvent(Event):
    type: Literal["sub/navigation-command"] = "sub/navigation-command"
    command: Literal["navigate", "stop", "route"]
    waypoints: list[Waypoint] = Field(default_factory=list)


class OmnibusDriver(Component):
    # Connection fields declare managed connections whose transport source
    # (host/port) is configured in `ceres.yaml`, not in code. This lets the same
    # driver class be reused for different instruments by changing the config.
    #
    # `SplitByLine` splits the incoming byte stream on newlines, producing one
    # `Message` per line. The `suffix` appends a newline to outgoing sends.
    # `receive_timeout` disconnects if no data arrives within that window.
    navigation: Bound[Connection] | None = Connection.Field(
        splitter=SplitByLine(),
        suffix=b"\n",
        receive_timeout=10,
    )

    environment: Bound[Connection] | None = Connection.Field(
        splitter=SplitByLine(),
        receive_timeout=15,
    )

    # A second environment sensor produces the same particle type, so the
    # console keeps its particles apart from the first's by connection.
    backup_environment: Bound[Connection] | None = Connection.Field(
        name="backup-environment",
        label="Backup Environment",
        splitter=SplitByLine(),
        receive_timeout=15,
    )
    """The spare environment sensor, whose simulator drops its link now and then."""

    # Binary frames over a UNIX socket, each write one message.
    power: Bound[Connection] | None = Connection.Field(splitter=SplitByChunk())
    """The battery monitor."""

    # `Mount` is a directory the component writes files into, listed in the
    # console's "Files" page. Its path is set in `ceres.yaml`.
    output: Bound[Mount] = Mount.Field(..., title="Output")

    # The exporters in `ceres.yaml` write here, one folder per day, so the
    # "Files" page browses the archive by date.
    archive: Bound[Mount] = Mount.Field(
        "./local/archive",
        title="Archive",
        layout="{yyyy}/{MM}/{dd}",
        files={"note": "notes/{HH}{mm}{ss}_{sequence}.txt"},
        atoms=["sequence"],
    )

    # Shipped with the example and never written, so the console offers it for
    # viewing only.
    calibration: Bound[Mount] = Mount.Field("./calibration", writable=False)

    # Typed configuration objects populated from `ceres.yaml` arguments.
    depth_limits: DepthLimits
    temperature_limits: TemperatureLimits

    health_check_interval: PositiveTimeDelta = timedelta(minutes=1)

    # RTSP URL of the submarine's video source, which the `video` query streams.
    stream: str

    @override
    def __setup__(self) -> None:
        """Initialize mutable state after the component is constructed."""
        self._status = SubmarineStatus()
        self._notes = 0

    # `@sieve(connection)` registers a method as a data parser for a specific
    # connection. Each message received on that connection is passed through
    # the method. Returning a particle stores it in the database. Returning
    # `None` skips the message.

    @sieve(navigation)
    async def parse_navigation(self, message: Message) -> NavigationParticle | None:
        try:
            return NavigationParticle.from_message(message)
        except ParseFailed as exception:
            self.system.log.warning(exception)
            return None

    def _environment_particle(self, message: Message) -> EnvironmentParticle | None:
        try:
            return EnvironmentParticle.from_message(message)
        except ParseFailed as exception:
            self.system.log.warning(exception)
            return None

    @sieve(environment)
    async def parse_environment(self, message: Message) -> EnvironmentParticle | None:
        return self._environment_particle(message)

    # Separate sieves preserve the source connection on each particle.
    @sieve(backup_environment)
    async def parse_backup_environment(
        self, message: Message
    ) -> EnvironmentParticle | None:
        return self._environment_particle(message)

    @sieve(power)
    async def parse_power(self, message: Message) -> PowerParticle | None:
        try:
            return PowerParticle.from_message(message)
        except ParseFailed as exception:
            self.system.log.warning(exception)
            return None

    # `@listener` reacts to events emitted by the component system. The event
    # type is inferred from the method's type hint. Use `event.connection` to
    # determine which connection triggered the event.

    @listener
    def on_connected(self, event: ConnectedEvent) -> None:
        if event.connection == "navigation":
            self._status.navigation_connected = True
            self.system.log.info("Navigation link established.")
        elif event.connection == "environment":
            self._status.environment_connected = True
            self.system.log.info("Environment sensor link established.")

    @listener
    def on_disconnected(self, event: DisconnectedEvent) -> None:
        if event.connection == "navigation":
            self._status.navigation_connected = False
            self.system.alerts.emit(
                Level.WARNING,
                "sub/navigation-lost",
                {"message": "Navigation data link lost."},
            )
        elif event.connection == "environment":
            self._status.environment_connected = False
            self.system.alerts.emit(
                Level.WARNING,
                "sub/environment-lost",
                {"message": "Environment sensor link lost."},
            )

    # A local listener receives all matching events from this component,
    # including `ParticleEvent`s emitted by the sieves above.
    @listener
    def on_particle(self, event: ParticleEvent) -> None:
        if isinstance(event.particle.data, NavigationData):
            navigation = event.particle.data
            self._status.latest_depth = float(navigation.depth)
            self._status.latest_heading = float(navigation.heading)
            self._status.latest_speed = float(navigation.speed)
            self._check_depth(float(navigation.depth))
            self._write_data_file(
                "navigation",
                f"{event.particle.timestamp.isoformat()},"
                f"{navigation.latitude},{navigation.longitude},"
                f"{navigation.depth},{navigation.heading},{navigation.speed}\n",
            )

        elif isinstance(event.particle.data, EnvironmentData):
            environment = event.particle.data
            self._status.latest_temperature = float(environment.temperature)
            self._check_temperature(float(environment.temperature))
            self._write_data_file(
                "environment",
                f"{event.particle.timestamp.isoformat()},"
                f"{environment.temperature},{environment.salinity},"
                f"{environment.pressure},{environment.dissolved_oxygen}\n",
            )

    # `@routine` marks a method as a long-running background task.
    # `restart="always"` means the routine restarts after completion or failure,
    # with a delay of `restart_delay` seconds between restarts.

    @routine(restart="always", restart_delay=60)
    async def health_check(self) -> None:
        while True:
            await sleep(self.health_check_interval)

            if not self._status.navigation_connected:
                self.system.alerts.emit(
                    Level.ERROR,
                    "sub/health-check-failed",
                    {"reason": "Navigation link is down."},
                )

            if not self._status.environment_connected:
                self.system.alerts.emit(
                    Level.ERROR,
                    "sub/health-check-failed",
                    {"reason": "Environment sensor link is down."},
                )

            recent_count = await self.system.particles.where(
                after=self.health_check_interval,
            ).count()
            self.system.log.info(
                f"Health check: {recent_count} particles in the last "
                f"{int(self.health_check_interval.total_seconds())}s."
            )

    # `@query` exposes a read-only RPC endpoint accessible from the CLI, web
    # console, and REST API.

    @query
    async def status(self) -> dict:
        return {
            "navigation_connected": self._status.navigation_connected,
            "environment_connected": self._status.environment_connected,
            "latest_depth": self._status.latest_depth,
            "latest_temperature": self._status.latest_temperature,
            "latest_heading": self._status.latest_heading,
            "latest_speed": self._status.latest_speed,
        }

    @query
    async def recent_navigation(self, limit: int = 10) -> list[dict]:
        particles = (
            await self.system.particles.of(NavigationParticle)
            .order_by("timestamp:desc")
            .limit(limit)
        )
        return [
            {
                "timestamp": particle.timestamp.isoformat(),
                "latitude": particle.data.latitude,
                "longitude": particle.data.longitude,
                "depth": particle.data.depth,
                "heading": particle.data.heading,
                "speed": particle.data.speed,
            }
            for particle in particles
        ]

    # `rtsp` proxies an RTSP source as a live MP4 stream. Returned from a query, the console plays it
    # in a video widget, over WebRTC when the server enables it.

    @query(media="video")
    async def video(self) -> StreamingOutput:
        return await rtsp(self.stream)

    @query(media="text/csv")
    async def navigation_track(self, limit: int = 1000) -> FileOutput:
        """Download the most recent navigation fixes as a CSV file.

        Args:
            limit: How many fixes to include, newest first.
        """
        particles = (
            await self.system.particles.of(NavigationParticle)
            .order_by("timestamp:desc")
            .limit(limit)
        )
        with NamedTemporaryFile("w", suffix=".csv", delete=False) as file:
            file.write("timestamp,latitude,longitude,depth\n")
            for particle in particles:
                navigation = particle.data
                file.write(
                    f"{particle.timestamp.isoformat()},{navigation.latitude},"
                    f"{navigation.longitude},{navigation.depth}\n"
                )

        return FileOutput(file.name, http_filename="navigation-track.csv")

    # Each restart policy, beside `health_check` restarting always.

    @routine
    async def announce(self) -> None:
        """Run once at start, never restarted."""
        self.system.log.info("Omnibus submarine online.")

    @routine(restart="on-completed", restart_delay=timedelta(minutes=5))
    async def report(self) -> None:
        """Log a status summary and return, restarted every five minutes."""
        status = await self.status()
        self.system.log.info(f"Status report: {status}.")

    @routine(restart="on-exception", restart_delay=30)
    async def watchdog(self) -> None:
        """Watch the links, crashing now and then to show a routine restarting after an error."""
        while True:
            await sleep(60)
            if random() < 0.1:
                raise RuntimeError("The watchdog lost track of the links.")

    # `@action` exposes a mutating RPC endpoint. Actions can modify state, send
    # commands to instruments, or perform side effects. Like queries, they are
    # accessible from the CLI, web console, and REST API.

    @action
    async def navigate_to(self, latitude: float, longitude: float) -> dict:
        connection = self.system.connections.get("navigation")
        if connection is None:
            return {"status": "error", "reason": "Navigation link is not configured."}

        command = f"NAV_TO {latitude:.6f} {longitude:.6f}".encode()
        await connection.send(command)
        self.system.events.emit(
            NavigationCommandEvent,
            command="navigate",
            waypoints=[Waypoint(latitude=latitude, longitude=longitude)],
        )
        self.system.log.info(
            f"Navigation command sent: heading to ({latitude:.6f}, {longitude:.6f})."
        )
        return {"status": "ok", "latitude": latitude, "longitude": longitude}

    @action
    async def stop_navigation(self) -> dict:
        connection = self.system.connections.get("navigation")
        if connection is None:
            return {"status": "error", "reason": "Navigation link is not configured."}

        await connection.send(b"NAV_STOP")
        self.system.events.emit(NavigationCommandEvent, command="stop")
        self.system.log.info("Navigation stop command sent.")
        return {"status": "ok"}

    @action
    async def follow_route(self, waypoints: list[Waypoint], speed: float = 4.0) -> dict:
        """Steer through each waypoint in turn, holding at each as long as it asks.

        Args:
            waypoints: The positions to pass, in order.
            speed: The speed to hold between waypoints, in knots.

        Returns:
            How many waypoints were reached.

        Raises:
            ValueError: If the route is empty.
        """
        if not waypoints:
            raise ValueError("A route needs at least one waypoint.")

        self.system.events.emit(
            NavigationCommandEvent, command="route", waypoints=waypoints
        )
        for index, waypoint in enumerate(waypoints, start=1):
            await self.navigate_to(waypoint.latitude, waypoint.longitude)
            self.system.log.info(f"Waypoint {index} of {len(waypoints)} at {speed} kn.")
            await sleep(waypoint.hold_seconds)

        return {"reached": len(waypoints)}

    @action
    async def survey(self, minutes: int = 2) -> dict:
        """Sample the water column for a while, reporting progress each ten seconds.

        Cancelling the call from the console stops the survey early and logs where it stopped.

        Args:
            minutes: How long to survey.
        """
        steps = minutes * 6
        try:
            for step in range(1, steps + 1):
                await sleep(10)
                self.system.log.info(f"Survey {step} of {steps} samples taken.")
        except CancelledError:
            self.system.log.warning("Survey cancelled before it finished.")
            raise

        return {"samples": steps}

    @action
    async def raise_alarm(
        self, level: Level, reason: str = "Raised from the console."
    ) -> dict:
        """Emit an alert and a log entry at `level`, to see how each level shows.

        Args:
            level: How severe the alarm is.
            reason: What the alarm says.
        """
        self.system.alerts.emit(level, "sub/manual-alarm", {"reason": reason})
        match level:
            case Level.DEBUG:
                self.system.log.debug(reason)
            case Level.INFO:
                self.system.log.info(reason)
            case Level.WARNING:
                self.system.log.warning(reason)
            case Level.ERROR:
                self.system.log.error(reason)
            case Level.CRITICAL:
                self.system.log.critical(reason)

        return {"level": level}

    @action
    async def write_note(self, text: str) -> dict:
        """Keep a note in today's archive folder, named by the time and a sequence number.

        Args:
            text: What the note says.
        """
        self._notes += 1
        path = self.archive.file("note", utc(), {"sequence": self._notes})
        path.write_text(text + "\n")
        return {"name": path.name}

    @query
    async def calibration_coefficients(self) -> str:
        """Read the instrument coefficients shipped in the read-only calibration mount."""
        return (self.calibration / "coefficients.yaml").read_text()

    @action
    async def synchronize_clock(self) -> dict:
        """Synchronize the instrument clock, failing a third of the time.

        The `synchronize-clock` job in `ceres.yaml` calls it on a schedule with retries, so its
        failures show retried runs.
        """
        if random() < 1 / 3:
            raise TimeoutError("The instrument clock did not answer.")

        return {"synchronized": utc().isoformat()}

    @action
    async def clear_alerts(self, before_seconds: int = 3600) -> dict:
        cutoff = utc() - timedelta(seconds=before_seconds)
        count = await self.system.alerts.where(before=cutoff).count()
        await self.system.alerts.where(before=cutoff).delete()
        self.system.log.info(f"Cleared {count} alerts older than {before_seconds}s.")
        return {"cleared": count}

    def _check_depth(self, depth: float) -> None:
        if depth >= self.depth_limits.critical:
            self.system.alerts.emit(
                Level.ERROR,
                "sub/depth-critical",
                {"depth": depth, "limit": self.depth_limits.critical},
            )
        elif depth >= self.depth_limits.warning:
            self.system.alerts.emit(
                Level.WARNING,
                "sub/depth-warning",
                {"depth": depth, "limit": self.depth_limits.warning},
            )

    def _check_temperature(self, temperature: float) -> None:
        if temperature < self.temperature_limits.low:
            self.system.alerts.emit(
                Level.WARNING,
                "sub/temperature-low",
                {
                    "temperature": temperature,
                    "limit": self.temperature_limits.low,
                },
            )
        elif temperature > self.temperature_limits.high:
            self.system.alerts.emit(
                Level.WARNING,
                "sub/temperature-high",
                {
                    "temperature": temperature,
                    "limit": self.temperature_limits.high,
                },
            )

    def _write_data_file(self, category: str, line: str) -> None:
        """Append a line to a daily CSV file organized by category and date."""
        path = utc().strftime(f"{category}/%Y/%m-%d.csv")
        self.output.append(path, line.encode())
