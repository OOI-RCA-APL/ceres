from typing import TYPE_CHECKING, Any

from pydantic import Field, PositiveInt

from ceres.__internal__.entity import (
    BaseAddressEntity,
    BaseAddressEntityCreate,
    BaseAddressEntityField,
    BaseAddressEntityFilter,
    BaseAddressEntityOrder,
    BaseAddressEntityUpdate,
    BaseEntity,
    BaseEntityFilter,
    BaseEntityQuery,
    BaseEntityUpdate,
    BaseTimestampEntity,
    BaseTimestampEntityCreate,
    BaseTimestampEntityField,
    BaseTimestampEntityFilter,
    BaseTimestampEntityOrder,
    BaseTimestampEntityUpdate,
    BaseUUIDEntity,
    BaseUUIDEntityCreate,
    BaseUUIDEntityField,
    BaseUUIDEntityFilter,
    BaseUUIDEntityOrder,
    BaseUUIDEntityUpdate,
    EntityQuery,
)
from ceres.data import DateTime, PositiveTimeDelta, StrEnum
from ceres.timing import utc

if TYPE_CHECKING:
    from datetime import timedelta

type BaseRecordField = BaseUUIDEntityField | BaseAddressEntityField | BaseTimestampEntityField
type BaseRecordOrder = BaseUUIDEntityOrder | BaseAddressEntityOrder | BaseTimestampEntityOrder


class SubsampleSelect(StrEnum):
    """
    Specifies which sample to choose per subsampled time bucket.
    """

    FIRST = "first"
    """Choose the first sample in each time bucket."""
    LAST = "last"
    """Choose the last sample in each time bucket."""


class RecordQuery[
    RecordT: BaseRecord,
    FilterT: BaseEntityFilter[Any, Any, Any],
    UpdateT: BaseEntityUpdate,
    QueryT: EntityQuery[Any, Any, Any],
](BaseEntityQuery[RecordT, FilterT, UpdateT, QueryT]):
    """Record queries can select one record per time bucket."""

    __slots__ = ()

    def subsample(
        self,
        *,
        every: timedelta | None = None,
        count: int | None = None,
        select: SubsampleSelect = SubsampleSelect.FIRST,
    ) -> QueryT:
        """Return a new query reading at most one record per time bucket.

        Args:
            every: The length of each bucket.
            count: The number of equal buckets the time window divides into, which needs a
                window with a start and an end.
            select: Which record each bucket keeps.

        Returns:
            A new query with the subsampling.

        Raises:
            ValueError: If neither or both of `every` and `count` are given.
        """
        if (every is None) == (count is None):
            raise ValueError("Subsample by exactly one of `every` and `count`.")

        keys: dict[str, Any] = {"subsample_select": select}
        if every is not None:
            keys["subsample_every"] = every
        else:
            keys["subsample"] = count

        return self._narrowed((), keys)


class BaseRecordFilter[
    RecordT: BaseRecord,
    FieldT: str,
    OrderT: str,
](
    BaseTimestampEntityFilter[RecordT, FieldT, OrderT],
    BaseAddressEntityFilter[RecordT, FieldT, OrderT],
    BaseUUIDEntityFilter[RecordT, FieldT, OrderT],
):
    """Filter for record queries, adding time-based subsampling on top of the standard filters."""

    subsample_every: PositiveTimeDelta | None = None
    """Select at most one record per this interval of time.

    For example, `after` 1 hour ago with `subsample_every` 1 minute selects one record per minute
    of the last hour.
    """

    subsample: PositiveInt | None = None
    """Select at most one record in each of this many equal divisions of the time window.

    The window needs a start and an end, from `after` and `before` or conditions on
    `timestamp` or `age`. For example, `after` 1 hour ago with `subsample` 60 selects one record
    per minute of the last hour.
    """

    subsample_select: SubsampleSelect | None = None
    """Which record each subsampled bucket keeps, `SubsampleSelect.FIRST` when unset."""


class BaseRecordCreate(
    BaseTimestampEntityCreate,
    BaseAddressEntityCreate,
    BaseUUIDEntityCreate,
    abstract=True,
    slots=True,
):
    """Base creation data for records, defaulting `timestamp` to the current UTC time."""

    timestamp: DateTime = Field(default_factory=utc)


class BaseRecordUpdate(
    BaseTimestampEntityUpdate,
    BaseAddressEntityUpdate,
    BaseUUIDEntityUpdate,
    total=False,
):
    """TypedDict of mutable record fields available for update operations."""

    timestamp: DateTime


class BaseRecord(
    BaseTimestampEntity,
    BaseAddressEntity,
    BaseUUIDEntity,
    BaseEntity,
    BaseRecordCreate,
    abstract=True,
    slots=True,
):
    """Abstract base for record entities that combine a UUID, address, and timestamp."""

    pass
