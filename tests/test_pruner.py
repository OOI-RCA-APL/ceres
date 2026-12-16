from collections.abc import Iterable
from typing import TYPE_CHECKING, override

import pytest

from ceres import Component, Condition, Engine
from ceres.address import Address
from ceres.config import LogEntryPrunerConfig, MessagePrunerConfig, PrunerConfig
from ceres.data import validate
from ceres.level import Level
from ceres.logs import LogEntry
from ceres.schedule import CronSchedule
from tests.testing import wait_for_condition

if TYPE_CHECKING:
    from pathlib import Path


class PrunedComponent(Component):
    @override
    def __static_pruners__(self) -> Iterable[PrunerConfig]:
        return (
            MessagePrunerConfig(
                name="old-messages",
                schedule=CronSchedule(crontab="0 12 * * *"),
                where=Condition({"age": {"gt": "90d"}}),
            ),
        )


def test_component_with_pruner() -> None:
    component = PrunedComponent()

    pruner = component.system.pruners.get("old-messages")

    assert pruner is not None
    assert pruner.name == "old-messages"


def test_a_pruner_reads_its_records_through_where() -> None:
    pruner = validate(
        MessagePrunerConfig,
        {
            "name": "a",
            "schedule": "0 * * * *",
            "where": [{"connection": "a"}, {"age": {"gt": "1d"}}],
        },
    )

    assert pruner.filter.where == [{"and": [{"connection": "a"}, {"age": {"gt": "1d"}}]}]


@pytest.mark.parametrize(
    ("data", "refusal"),
    [
        ({"filter": {"connection": "a"}}, "selects records with `where:`"),
        ({"where": {"level": "warning"}}, "level"),
    ],
)
def test_a_pruner_refuses_what_its_records_cannot_hold(data: dict, refusal: str) -> None:
    with pytest.raises(ValueError, match=refusal):
        validate(MessagePrunerConfig, {"name": "a", "schedule": "0 * * * *", **data})


async def test_an_engine_pruner_deletes_at_every_address(tmp_path: Path) -> None:
    path = tmp_path / "ceres.yaml"
    path.write_text(f"components: []\ndatabase: {{type: sqlite, path: {tmp_path / 'r.sqlite'}}}\n")
    engine = Engine()
    await engine.load(path, checks=())
    engine.start()
    try:
        await wait_for_condition("the engine starts", engine._started.is_set, 30)
        for address in ("@a", "@b.c", "@"):
            engine.store(LogEntry(address=Address(address), level=Level.INFO, content="old"))

        engine.store(LogEntry(address=Address("@a"), level=Level.INFO, content="new"))

        async def counted(content: str, expected: int) -> bool:
            return await engine.logs.where(LogEntry.content == content).count() == expected

        await wait_for_condition("the records are stored", lambda: counted("old", 3), 30)
        engine.pruners.add(
            validate(
                LogEntryPrunerConfig,
                {"name": "old", "schedule": "1s", "where": {"content": "old"}},
            )
        )

        await wait_for_condition("the engine pruner ran", lambda: counted("old", 0), 30)
        assert await counted("new", 1)
    finally:
        await engine.stop()
