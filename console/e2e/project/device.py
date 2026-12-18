from typing import Literal

from ceres import CancelledError, Component, Particle, ParticleData, action, query, sleep


class ReadingData(ParticleData):
    value: float


class Reading(Particle[ReadingData]):
    """A value the end-to-end tests store on demand, for the widgets that read particles."""

    type: Literal["reading"] = "reading"


class Device(Component):
    """A component whose procedures the end-to-end tests call from the console."""

    __particles__ = (Reading,)

    @query
    async def echo(self, text: str = "abc") -> str:
        """Answer with the text it was given."""
        return text

    @action
    async def hold(self, seconds: float = 30) -> str:
        """Wait for a number of seconds, logging whether it finished or was cancelled."""
        self.system.log.info("hold started")
        try:
            await sleep(seconds)
        except CancelledError:
            self.system.log.info("hold cancelled")
            raise

        self.system.log.info("hold finished")
        return "held"

    @action
    async def record(self, value: float = 1008.25) -> None:
        """Store a reading of `value`."""
        self.system.store(Reading(address=self.system.address, data=ReadingData(value=value)))
