"""A custom export format, written as a project would write one.

The `power` exporter in `ceres.yaml` names `TabWriter` as its format, so its files hold tab
separated values that a live exporter appends to and resumes after a restart.
"""

from datetime import datetime
from typing import ClassVar, override
from uuid import UUID

from ceres import ExportKey, ExportLineWriter, ExportRecord, ExportSchema


class TabWriter(ExportLineWriter):
    """Tab separated values, optionally with a header line."""

    extension: ClassVar[str] = ".tsv"
    resumable: ClassVar[bool] = True

    header_line: bool = False

    @staticmethod
    def cell(value: object) -> str:
        # A tab or line break inside a value would split its cell or its line.
        text = "" if value is None else str(value)
        return text.replace("\\", "\\\\").replace("\t", "\\t").replace("\n", "\\n")

    @override
    def header(self, schema: ExportSchema) -> bytes:
        names = (self.cell(name) for name in schema.names)
        return ("\t".join(names) + "\n").encode() if self.header_line else b""

    @override
    def encode(self, schema: ExportSchema, record: ExportRecord) -> bytes:
        return (
            "\t".join(self.cell(value) for value in schema.row(record)) + "\n"
        ).encode()

    @override
    def key(self, line: bytes) -> ExportKey:
        timestamp, id = line.rstrip(b"\n").split(b"\t", 2)[:2]
        return datetime.fromisoformat(timestamp.decode()), UUID(id.decode())
