import json
from datetime import UTC, datetime, timedelta
from pathlib import Path

import pytest
import yaml

from ceres.__internal__.core import canonical_condition
from ceres.condition import Condition, ConditionField
from ceres.data import to_json
from ceres.message import MessageDirection

FIXTURE = Path(__file__).parents[1] / "rust/ceres-database/fixtures/conditions.yaml"
ENTRIES = yaml.safe_load(FIXTURE.read_text())

DEPTH = ConditionField("data.depth")
NAME = ConditionField("data.name")
TYPE = ConditionField("type")


def canonical(table: str, condition: Condition) -> dict:
    """What the compiler reads `condition` as, in the canonical tree form."""
    return json.loads(canonical_condition(table, to_json(condition.to_json())))


@pytest.mark.parametrize(
    ("entry", "value"),
    [(entry, value) for entry in ENTRIES for value in entry["values"]],
)
def test_every_fixture_mapping_passes_through_unchanged(entry: dict, value: dict) -> None:
    assert canonical(entry["table"], Condition.of(value)) == entry["canonical"]


@pytest.mark.parametrize(
    ("built", "expected"),
    [
        (DEPTH > 10, {"data.depth": {"gt": 10}}),
        (DEPTH == 10, {"data.depth": {"eq": 10}}),
        (DEPTH == "10", {"data.depth": {"eq": "10"}}),
        (
            (DEPTH >= 1) & (DEPTH < 2),
            {"and": [{"data.depth": {"ge": 1}}, {"data.depth": {"lt": 2}}]},
        ),
        (
            (DEPTH < 0) | (DEPTH > 50),
            {"or": [{"data.depth": {"lt": 0}}, {"data.depth": {"gt": 50}}]},
        ),
        (~(DEPTH >= 0), {"not": {"data.depth": {"ge": 0}}}),
        (ConditionField("data.alarm").exists(False), {"data.alarm": {"exists": False}}),
        (TYPE == ["status", "reading"], {"type": {"eq": ["status", "reading"]}}),
        (TYPE != ["status", "reading"], {"type": {"ne": ["status", "reading"]}}),
        (TYPE.lower().startswith("read"), {"type": {"istarts-with": "read"}}),
        (NAME.startswith("nor"), {"data.name": {"starts-with": "nor"}}),
        (ConditionField("data.tags")[0] == "a", {"data.tags[0]": {"eq": "a"}}),
        (ConditionField("data")["odd key"] == "here", {"data['odd key']": {"eq": "here"}}),
        (ConditionField("data.tags") == [["a", "b"]], {"data.tags": {"eq": [["a", "b"]]}}),
        (
            {"data.on": True} | (TYPE == "status"),
            {"or": [{"data.on": {"eq": True}}, {"type": {"eq": "status"}}]},
        ),
        (
            (TYPE == "reading") & {"address": "@a"},
            {"and": [{"type": {"eq": "reading"}}, {"address": {"eq": "@a"}}]},
        ),
        (ConditionField("age") < timedelta(hours=1), {"age": {"lt": "1h"}}),
        (
            ConditionField("timestamp") >= datetime(2026, 1, 1, tzinfo=UTC),
            {"timestamp": {"ge": "2026-01-01T00:00:00Z"}},
        ),
        (ConditionField("timestamp").hour >= 6, {"timestamp.hour": {"ge": 6}}),
    ],
)
def test_a_built_condition_reads_as_its_tree(built: Condition, expected: dict) -> None:
    assert canonical("particles", built) == canonical("particles", Condition(expected))


def test_message_data_and_enums_encode_as_their_text() -> None:
    direction = ConditionField("direction") == MessageDirection.RECEIVE
    data = ConditionField("data").startswith(b"P")

    assert canonical("messages", direction) == {"direction": {"eq": "receive"}}
    assert canonical("messages", data) == {"data": {"starts-with": "P"}}


def test_a_missing_column_compares_as_absent() -> None:
    connection = ConditionField("connection")

    assert (connection == None).to_json() == {"connection": {"exists": False}}  # noqa: E711
    assert (connection != None).to_json() == {"connection": {"exists": True}}  # noqa: E711


def test_a_data_field_implies_its_particle_type() -> None:
    depth = ConditionField("data.depth", implied=Condition({"type": "reading"}))

    assert (depth > 10).to_json() == {
        "and": [{"type": "reading"}, {"data.depth": {"gt": 10}}],
    }


@pytest.mark.parametrize(
    "misuse",
    [
        lambda: bool(DEPTH > 1),
        lambda: 0 < DEPTH < 10,
        lambda: (DEPTH > 1) and (DEPTH < 2),
    ],
)
def test_a_condition_refuses_a_truth_value(misuse) -> None:
    with pytest.raises(TypeError, match="no truth value"):
        misuse()


def test_case_folding_refuses_an_ordering() -> None:
    with pytest.raises(TypeError, match="without regard to case"):
        _ = NAME.lower() > "a"
