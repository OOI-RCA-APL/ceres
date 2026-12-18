from datetime import timedelta

import pytest

from ceres import Address, Condition, Database, Level, LogEntry, Message, MessageDirection
from ceres.channel import Channel
from ceres.message import MessageOutputChannel

pytestmark = pytest.mark.databases()
"""Every backend, since each compiles the conditions to its own SQL."""

ENTRIES = [
    ("@a", Level.INFO, "started"),
    ("@a", Level.WARNING, "slow reply"),
    ("@a.b", Level.ERROR, "lost link"),
    ("@c", Level.WARNING, "Slow start"),
]


async def stored() -> Database:
    """A database holding `ENTRIES` as log entries, in that order."""
    database = Database()
    for address, level, content in ENTRIES:
        await database.logs.create(
            LogEntry.Create(address=Address(address), level=level, content=content)
        )

    return database


async def contents(query) -> list[str]:
    return [entry.content for entry in await query.order_by("content")]


@pytest.mark.parametrize(
    ("conditions", "expected"),
    [
        ((LogEntry.level >= Level.WARNING,), ["Slow start", "lost link", "slow reply"]),
        (({"level": {"ge": "warning"}},), ["Slow start", "lost link", "slow reply"]),
        ((lambda entry: entry.address == "@a:all",), ["lost link", "slow reply", "started"]),
        ((LogEntry.content.lower().startswith("slow"),), ["Slow start", "slow reply"]),
        (
            ((LogEntry.level == Level.WARNING) | (LogEntry.address == "@a.b"),),
            ["Slow start", "lost link", "slow reply"],
        ),
        ((~(LogEntry.level == Level.WARNING),), ["lost link", "started"]),
        (
            (LogEntry.level >= Level.WARNING, LogEntry.address == "@a:all"),
            ["lost link", "slow reply"],
        ),
        (([{"level": "warning"}, {"address": "@c"}],), ["Slow start"]),
    ],
)
async def test_a_query_holds_every_condition_it_was_given(conditions, expected) -> None:
    database = await stored()

    assert await contents(database.logs.where(*conditions)) == expected


async def test_conditions_chain_and_join_the_window() -> None:
    database = await stored()
    query = (
        database.logs.where(LogEntry.level >= Level.WARNING)
        .where(LogEntry.address == "@a:all")
        .where(after=timedelta(hours=1))
    )

    assert await contents(query) == ["lost link", "slow reply"]
    assert await query.count() == 2
    assert await contents(query.limit(1)) == ["lost link"]
    assert await contents(query.offset(1)) == ["slow reply"]


async def test_a_bare_comparison_is_refused_with_its_reason() -> None:
    database = await stored()

    with pytest.raises(TypeError, match="ran in Python"):
        database.logs.where("@a" == "@a")


async def test_a_stream_matches_conditions_and_keeps_by_predicate() -> None:
    source: Channel[Message] = Channel()
    received = MessageOutputChannel(source).where(
        Message.direction == MessageDirection.RECEIVE,
        Condition({"address": "@a:all"}),
    )
    kept = received.keep(lambda message: len(message.data) > 2)

    with received.read() as conditioned, kept.read() as predicated:
        for address, direction, data in [
            ("@a", MessageDirection.RECEIVE, b"pong"),
            ("@a", MessageDirection.SEND, b"ping"),
            ("@b", MessageDirection.RECEIVE, b"pong"),
            ("@a.b", MessageDirection.RECEIVE, b"ok"),
        ]:
            source.put(Message(address=Address(address), direction=direction, data=data))

        assert [message.data for message in conditioned.clear()] == [b"pong", b"ok"]
        assert [message.data for message in predicated.clear()] == [b"pong"]
