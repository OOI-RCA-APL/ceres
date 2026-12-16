from collections.abc import Iterable
from typing import override

import pytest

from ceres import Component, Condition
from ceres.config import MessagePrunerConfig, PrunerConfig
from ceres.data import validate
from ceres.schedule import CronSchedule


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
