from datetime import datetime, timedelta

import pytest

from ceres import TCPSource
from ceres.connection import Buffer, Chunk, Connection, SplitByLine, Splitter
from ceres.data import adapt
from ceres.schedule import CronSchedule, IntervalSchedule, Schedule


def test_buffer_general():
    start = datetime(2000, 1, 1)
    buffer = Buffer()
    assert not bool(buffer)
    buffer.push(b"abc", start)
    buffer.push(b"def", start + timedelta(seconds=1))
    buffer.push(b"ghi", timedelta(seconds=1))
    assert buffer == Buffer(
        [
            (b"abc", start),
            (b"def", start + timedelta(seconds=1)),
            (b"ghi", start + timedelta(seconds=2)),
        ]
    )
    assert bool(buffer)

    assert buffer.pop(2) == Chunk(b"ab", start)
    assert buffer.data == b"cdefghi"
    assert buffer.size == len(b"cdefghi")
    assert bool(buffer)
    assert len(buffer) == buffer.size
    assert buffer == Buffer(
        [
            (b"c", start),
            (b"def", start + timedelta(seconds=1)),
            (b"ghi", start + timedelta(seconds=2)),
        ]
    )

    assert buffer.pop(1) == Chunk(b"c", start)
    assert buffer.data == b"defghi"
    assert buffer.pop(3) == Chunk(b"def", start + timedelta(seconds=1))
    assert buffer.data == b"ghi"
    assert buffer.size == len(b"ghi")

    buffer.pop(1)
    assert buffer == Buffer([(b"hi", start + timedelta(seconds=2))])
    chunk = buffer.pop(20)
    assert buffer.data == b""
    assert buffer.size == 0
    assert not bool(buffer)
    assert chunk == Chunk(b"hi", start + timedelta(seconds=2))

    assert buffer._data == b""
    assert buffer._entries == []
    assert buffer._start_position == 0
    assert not list(buffer.chunks)

    buffer.push(b"jkl", start)
    buffer.clear()
    assert not buffer
    assert not list(buffer.chunks)


@pytest.mark.parametrize(
    "splitter,data,chunks,remainder",
    [
        [
            None,
            [
                (b"abc", datetime(2000, 1, 1)),
                (b"def", datetime(2000, 1, 1) + timedelta(seconds=1)),
                (b"ghi", datetime(2000, 1, 1) + timedelta(seconds=2)),
            ],
            [
                (b"abc", datetime(2000, 1, 1)),
                (b"def", datetime(2000, 1, 1) + timedelta(seconds=1)),
                (b"ghi", datetime(2000, 1, 1) + timedelta(seconds=2)),
            ],
            b"",
        ],
        [
            SplitByLine(),
            [
                (b"abc\n", datetime(2000, 1, 1)),
                (b"de\n\nf", datetime(2000, 1, 1) + timedelta(seconds=1)),
                (b"gh\r\ni\njkl", datetime(2000, 1, 1) + timedelta(seconds=2)),
            ],
            [
                (b"abc\n", datetime(2000, 1, 1)),
                (b"de\n", datetime(2000, 1, 1) + timedelta(seconds=1)),
                (b"\n", datetime(2000, 1, 1) + timedelta(seconds=1)),
                (b"fgh\r\n", datetime(2000, 1, 1) + timedelta(seconds=2)),
                (b"i\n", datetime(2000, 1, 1) + timedelta(seconds=2)),
            ],
            b"jkl",
        ],
    ],
)
def test_connection_buffer_split_drain(
    splitter: Splitter | None,
    data: list[tuple[bytes, datetime]] | None,
    chunks: list[tuple[bytes, datetime]],
    remainder: bytes,
):
    buffer = Buffer(data)
    expected = [Chunk(data, timestamp) for data, timestamp in chunks]
    splits = [chunk.resolve() for chunk in buffer.split(splitter)]
    assert splits == expected
    drained = list(buffer.drain(splitter))
    assert drained == expected
    assert buffer.data == remainder


def test_pop_to_size():
    start = datetime(2000, 1, 1)
    buffer = Buffer(
        [
            (b"abc", start),
            (b"defghij", start + timedelta(seconds=1)),
        ]
    )
    popped = buffer.pop_to(5)
    assert popped == Chunk(b"abcde", start + timedelta(seconds=1))
    assert buffer.data == b"fghij"
    popped = buffer.pop_to(10)
    assert popped is None

    buffer = Buffer(
        [
            (b"abcde", start),
            (b"fghij", start + timedelta(seconds=1)),
            (b"klmno", start + timedelta(seconds=2)),
        ]
    )

    popped = buffer.pop_to(5, by=3)
    assert popped == Chunk(b"abcdefghijkl", start + timedelta(seconds=2))
    assert buffer.data == b"mno"


def test_source_reports_its_uri():
    from ceres import TCPSource
    from ceres.connection import UNIXSocketSource

    assert TCPSource(host="localhost", port=4001).uri == "tcp://localhost:4001"
    assert UNIXSocketSource(socket="/tmp/instrument.sock").uri == "unix:///tmp/instrument.sock"


def test_a_connection_reports_the_uri_of_its_source():
    from ceres import TCPSource
    from ceres.connection import Connection

    connection = Connection(source=TCPSource(host="localhost", port=4002))
    assert connection.uri == "tcp://localhost:4002"


def test_a_connection_carries_its_own_label_and_description():
    from ceres import TCPSource
    from ceres.connection import Connection

    connection = Connection(
        source=TCPSource(host="localhost", port=4001),
        label="Pressure 1",
        description="Upstream pressure gauge.",
    )
    assert connection.label == "Pressure 1"
    assert connection.description == "Upstream pressure gauge."

    bare = Connection(source=TCPSource(host="localhost", port=4001))
    assert bare.label is None
    assert bare.description is None


@pytest.mark.parametrize(
    "written,expected",
    [
        ("5s", IntervalSchedule(interval=timedelta(seconds=5))),
        ("*/5 * * * *", CronSchedule(crontab="*/5 * * * *")),
    ],
)
def test_a_reconnect_schedule_takes_the_shorthand_forms(written: str, expected: Schedule):
    connection = adapt(Connection).validate_python(
        {"source": TCPSource(host="localhost", port=4001), "reconnect_schedule": written}
    )
    assert connection.reconnect_schedule == expected
