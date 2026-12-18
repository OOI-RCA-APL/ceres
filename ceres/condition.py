"""Conditions that select records, written with Python's own operators.

A condition is the `where` tree configuration files and the REST API carry. Code builds one
from a record class's fields, `Particle.address == "@sonde"`, or from a particle data class's
fields, `Reading.depth > 10`, and joins conditions with `&`, `|` and `~`. A mapping written in
the tree's own form, `{"data.depth": {"gt": 10}}`, stands anywhere a condition does.
"""

import json
from collections.abc import Callable, Mapping, Sequence
from datetime import datetime, timedelta
from enum import Enum
from typing import TYPE_CHECKING, Any, Final, Self, TypedDict, cast, override
from uuid import UUID

from pydantic_core import CoreSchema, core_schema

from ceres.data import JSONValue, simplify

if TYPE_CHECKING:
    from pydantic import GetCoreSchemaHandler

__all__ = [
    "Condition",
    "ConditionField",
    "ConditionInput",
    "ConditionLike",
    "ConditionValue",
    "Criteria",
    "FieldCriteria",
]

type ConditionValue = str | int | float | bool | datetime | timedelta | UUID | bytes | Enum | None
"""One value a condition compares a field with."""

Criteria = TypedDict(
    "Criteria",
    {
        "eq": ConditionValue | Sequence[ConditionValue],
        "ne": ConditionValue | Sequence[ConditionValue],
        "lt": ConditionValue,
        "le": ConditionValue,
        "gt": ConditionValue,
        "ge": ConditionValue,
        "contains": str | bytes,
        "starts-with": str | bytes,
        "ends-with": str | bytes,
        "ieq": str | Sequence[str],
        "ine": str | Sequence[str],
        "icontains": str,
        "istarts-with": str,
        "iends-with": str,
        "exists": bool,
        "and": Sequence["Criteria"],
        "or": Sequence["Criteria"],
        "not": "Criteria",
    },
    total=False,
)
"""The operator map a field's condition takes, `{"gt": 10, "lt": 20}`, every operator holding."""

type FieldCriteria[T] = T | Sequence[T] | Criteria
"""A field's condition: a value it equals, a list of values it equals any of, or an operator
map."""

type ConditionLike[WhereT = Mapping[str, Any]] = (
    Condition | ConditionField | WhereT | Sequence[Condition | ConditionField | WhereT]
)
"""A condition, a boolean field standing alone, a mapping in the tree form configuration files
hold, or a list of these, all of which hold. `WhereT` types the mapping, such as
`ParticleWhere`."""

type ConditionInput[T, WhereT = Mapping[str, Any]] = (
    ConditionLike[WhereT] | bool | Callable[[type[T]], ConditionLike[WhereT] | bool]
)
"""What `.where(...)` takes for records of class `T`: a condition in any of its forms, or a
function of the class returning one.

`bool` appears because a type checker reads `Particle.address == "@sonde"` as one.
"""


class Condition:
    """One condition on records, held in the tree form the compiler reads.

    Conditions are immutable. `a & b` holds when both hold, `a | b` when either does, and `~a`
    when `a` does not. A mapping in the tree form joins with a condition on either side.
    """

    __slots__ = ("_tree",)

    def __init__(self, tree: Mapping[str, Any], /) -> None:
        self._tree: Final[dict[str, Any]] = dict(tree)

    @classmethod
    def of(cls, value: ConditionInput[Any], /, target: type | None = None) -> Condition:
        """Return `value` as a condition.

        Args:
            value: A condition, a mapping in the tree form, a list of either, all of which
                hold, or a function of `target` returning one.
            target: The record class a function receives, the class its fields read from.

        Returns:
            The condition `value` holds.

        Raises:
            TypeError: If `value` is none of these, such as a `bool` from a comparison that
                ran in Python rather than on a record class's field.
        """
        if callable(value) and not isinstance(value, Condition | type):
            if target is None:
                raise TypeError("a function condition needs the record class it reads from")

            value = value(target)

        if isinstance(value, Condition):
            return value

        # A boolean field standing alone, `Workspace.owned`, holds when the field is true.
        if isinstance(value, ConditionField):
            return value == True  # noqa: E712

        if isinstance(value, Mapping):
            return cls(value)

        if isinstance(value, Sequence) and not isinstance(value, str):
            return cls({"and": [cls.of(item, target)._tree for item in value]})

        if isinstance(value, bool):
            raise TypeError(
                "a condition compares a record class's field, such as "
                "`Particle.address == '@sonde'`, but this comparison ran in Python and gave "
                f"`{value}`. Compare a field read from the class, not from a record or a value."
            )

        raise TypeError(
            f"a condition is built from a record class's fields, such as "
            f"`Particle.address == '@sonde'`, or written as a mapping, not {value!r}"
        )

    def to_json(self) -> dict[str, JSONValue]:
        """Return the condition's tree, as configuration files and the REST API write it."""
        return _encoded(self._tree)

    def canonical(self, table: str, /) -> Condition:
        """Return the condition as the compiler reads it against `table`.

        Args:
            table: The record table the condition selects from, such as `particles`.

        Returns:
            The condition in its canonical tree form.

        Raises:
            ValueError: If the compiler refuses the condition, naming what it refused.
        """
        from ceres.__internal__.core import canonical_condition

        return Condition(json.loads(canonical_condition(table, json.dumps(self.to_json()))))

    def pinned(self, field: str, /) -> list[JSONValue] | None:
        """Return the values every match holds in `field`, `None` when the condition leaves it
        open.

        Only an equality at the top, or inside a top-level `and`, pins a field, since anything
        under `or` or `not` lets other values through.
        """
        return _pinned(self.to_json(), field)

    def mentions(self, field: str, /) -> bool:
        """Whether any part of the condition reads `field`."""
        return _mentions(self.to_json(), field)

    @classmethod
    def __get_pydantic_core_schema__(
        cls, source: type[Any], handler: GetCoreSchemaHandler, /
    ) -> CoreSchema:
        def validated(value: object) -> Condition:
            try:
                return cls.of(cast("ConditionInput[Any]", value))
            except TypeError as error:
                raise ValueError(str(error)) from error

        # The input schema is what configuration files write: one condition map, or a list of
        # them that all hold.
        written = core_schema.dict_schema(core_schema.str_schema())
        return core_schema.no_info_plain_validator_function(
            validated,
            json_schema_input_schema=core_schema.union_schema(
                [written, core_schema.list_schema(written)]
            ),
            serialization=core_schema.plain_serializer_function_ser_schema(
                lambda condition: condition.to_json()
            ),
        )

    def __and__(self, other: ConditionLike, /) -> Condition:
        return Condition({"and": [*_joined("and", self), *_joined("and", Condition.of(other))]})

    def __rand__(self, other: ConditionLike, /) -> Condition:
        return Condition.of(other) & self

    def __or__(self, other: ConditionLike, /) -> Condition:
        return Condition({"or": [*_joined("or", self), *_joined("or", Condition.of(other))]})

    def __ror__(self, other: ConditionLike, /) -> Condition:
        return Condition.of(other) | self

    def __invert__(self) -> Condition:
        return Condition({"not": self._tree})

    def __bool__(self) -> bool:
        # A chained comparison or a missed pair of parentheses around `&` and `|` asks Python
        # for the condition's truth, which has none until it runs against a record.
        raise TypeError(
            "a condition has no truth value of its own. Write `&`, `|` and `~` rather than "
            "`and`, `or` and `not`, give each comparison inside them its own parentheses, "
            "and split a chained comparison such as `0 < x < 10` into `(x > 0) & (x < 10)`."
        )

    @override
    def __eq__(self, other: object, /) -> bool:
        if not isinstance(other, Condition):
            return NotImplemented

        return self.to_json() == other.to_json()

    @override
    def __hash__(self) -> int:
        return hash(repr(self.to_json()))

    @override
    def __repr__(self) -> str:
        return f"Condition({self.to_json()!r})"


class ConditionField:
    """A record field or data field to compare, written by its path.

    Comparing one gives a `Condition`: `==` and `!=` against a value, or against a list
    for any of its items, the ordering operators, and `startswith`, `endswith` and
    `contains` for text. `lower()` compares without regard to case. A field holding an
    object or an array reaches inside by attribute and by index: `Reading.position.x`,
    `Reading.samples[0]`.
    """

    __slots__ = ("_folded", "_implied", "_path")

    def __init__(
        self,
        path: str,
        /,
        *,
        implied: Condition | None = None,
        folded: bool = False,
    ) -> None:
        self._path: Final = path
        self._implied: Final = implied
        self._folded: Final = folded

    @property
    def path(self) -> str:
        """The field's path, such as `address` or `data.position.x`."""
        return self._path

    def lower(self) -> Self:
        """Return this field compared without regard to ASCII case."""
        return type(self)(self._path, implied=self._implied, folded=True)

    def startswith(self, prefix: object, /) -> Condition:
        """Return the condition that the field's text starts with `prefix`, or any of a list."""
        return self._criterion("starts-with", prefix, folding=True)

    def endswith(self, suffix: object, /) -> Condition:
        """Return the condition that the field's text ends with `suffix`, or any of a list."""
        return self._criterion("ends-with", suffix, folding=True)

    def contains(self, part: object, /) -> Condition:
        """Return the condition that the field's text holds `part`, or any of a list."""
        return self._criterion("contains", part, folding=True)

    def exists(self, exists: bool = True, /) -> Condition:
        """Return the condition that the field holds a value, or with `False` that it holds none."""
        return self._criterion("exists", exists)

    def __invert__(self) -> Condition:
        # A boolean field standing alone holds when the field is true, so `~` asks for false.
        return self._criterion("eq", False)

    @override
    def __eq__(self, value: object, /) -> Condition:  # type: ignore[override]
        if value is None and not self._path.startswith("data"):
            return self.exists(False)

        return self._criterion("eq", value, folding=True)

    @override
    def __ne__(self, value: object, /) -> Condition:  # type: ignore[override]
        if value is None and not self._path.startswith("data"):
            return self.exists()

        return self._criterion("ne", value, folding=True)

    def __lt__(self, value: object, /) -> Condition:
        return self._criterion("lt", value)

    def __le__(self, value: object, /) -> Condition:
        return self._criterion("le", value)

    def __gt__(self, value: object, /) -> Condition:
        return self._criterion("gt", value)

    def __ge__(self, value: object, /) -> Condition:
        return self._criterion("ge", value)

    def __getattr__(self, name: str) -> ConditionField:
        if name.startswith("_"):
            raise AttributeError(name)

        return ConditionField(f"{self._path}.{name}", implied=self._implied)

    def __getitem__(self, step: int | str, /) -> ConditionField:
        if isinstance(step, int):
            return ConditionField(f"{self._path}[{step}]", implied=self._implied)

        quoted = step.replace("\\", "\\\\").replace("'", "\\'")
        return ConditionField(f"{self._path}['{quoted}']", implied=self._implied)

    # A field is a description of a column rather than a value, so it hashes by identity and a
    # `set` of fields stays usable even though `==` builds a condition.
    @override
    def __hash__(self) -> int:
        return id(self)

    @override
    def __repr__(self) -> str:
        return f"ConditionField({self._path!r})"

    def _criterion(self, operator: str, value: object, *, folding: bool = False) -> Condition:
        if self._folded:
            if not folding:
                raise TypeError(f"`{operator}` does not compare without regard to case")

            operator = f"i{operator}"

        condition = Condition({self._path: {operator: value}})
        if self._implied is None:
            return condition

        return self._implied & condition


def _joined(operator: str, condition: Condition) -> list[Any]:
    """The items `condition` adds to an `operator` group, its own flattened into it."""
    tree = condition._tree
    if tuple(tree) == (operator,):
        return list(tree[operator])

    return [tree]


def _pinned(tree: JSONValue, field: str) -> list[JSONValue] | None:
    if not isinstance(tree, dict):
        return None

    for key, value in tree.items():
        if key == "and" and isinstance(value, list):
            for item in value:
                pinned = _pinned(item, field)
                if pinned is not None:
                    return pinned
        elif key == field:
            if isinstance(value, dict) and tuple(value) == ("eq",):
                value = value["eq"]
            if isinstance(value, list):
                return value
            if not isinstance(value, dict):
                return [value]

    return None


def _mentions(tree: JSONValue, field: str) -> bool:
    if isinstance(tree, list):
        return any(_mentions(item, field) for item in tree)

    if not isinstance(tree, dict):
        return False

    # A field's own criteria hold `or` and `not` too, but never another field, so only the
    # condition levels are walked.
    return any(
        key == field or (key in ("and", "or", "not") and _mentions(value, field))
        for key, value in tree.items()
    )


def _encoded(value: Any) -> Any:
    """Return `value` with every leaf in the form the condition tree takes.

    Message data is bytes and compares as Latin-1 text, as the REST API carries it. Times and
    durations take their ISO 8601 forms, and enumerations their values.
    """
    if isinstance(value, Condition):
        return value.to_json()

    if isinstance(value, Mapping):
        return {str(key): _encoded(item) for key, item in value.items()}

    if isinstance(value, Sequence) and not isinstance(value, str | bytes | bytearray):
        return [_encoded(item) for item in value]

    if isinstance(value, bytes | bytearray):
        return bytes(value).decode("latin-1")

    if isinstance(value, Enum):
        return value.value

    if isinstance(value, datetime | timedelta):
        return simplify(value)

    if value is None or isinstance(value, bool | int | float | str):
        return value

    return simplify(value)
