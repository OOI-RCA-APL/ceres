"""Per-viewer redaction of workspace data.

Workspace payloads embed widget configurations that reference components by address. A viewer
without view access on a referenced component must not receive that widget's configuration,
because addresses, labels, and series definitions all leak information about components that
are supposed to be invisible. `redact_workspace_data` walks a workspace `data` payload and
replaces any widget whose target the viewer cannot view with a restricted stub.

Only named component addresses are treated as targets. Wildcard selectors such as `@:all`
name no component, so their widgets carry nothing to hide and pass through unredacted, the
data they display is still gated per component by the record APIs at fetch time.

The same walk serves `pin_widget_addresses`, which makes those addresses absolute when a
workspace changes placement.
"""

from collections.abc import Callable, Iterator
from copy import deepcopy
from typing import Any

from ceres.address import Address, AddressSelector

__all__ = [
    "iter_widget_targets",
    "merge_redacted_widgets",
    "pin_widget_addresses",
    "redact_workspace_data",
]

_ADDRESS_KEYS = (
    "address",
    "commandAddress",
    "component",
    "particleAddress",
    "procedureAddress",
)
"""Widget configuration keys that hold a component address or selector."""

_PAGE_KEYS = (
    "pages",
    "slides",
    "tabs",
)
"""Widget configuration keys holding pages, each of which is a layout of its own."""


def _query_slots(query: Any) -> Iterator[tuple[dict[str, Any], str]]:
    """Yield the `value` slot of every address condition in a filter query, at any depth.

    A query is a list of conditions and of blocks holding `children`, nested arbitrarily. A
    condition names its field as `field`, or as `kind` in a workspace saved before conditions
    took an operator.
    """
    if not isinstance(query, list):
        return

    for item in query:
        if not isinstance(item, dict):
            continue

        if item.get("field", item.get("kind")) == "address":
            yield item, "value"

        yield from _query_slots(item.get("children"))


def _filtered_slots(holder: dict[str, Any]) -> Iterator[tuple[dict[str, Any], str]]:
    """Yield the address slots of a standard filter and query held by `holder`."""
    filter_value = holder.get("filter")
    if isinstance(filter_value, dict):
        yield filter_value, "address"

    yield from _query_slots(holder.get("query"))


def _source_slots(source: Any) -> Iterator[tuple[dict[str, Any], str]]:
    """Yield the address slots of one data source.

    A particle or component source names its own address, and a records source adds the
    addresses its filter and query name.
    """
    if not isinstance(source, dict):
        return

    yield source, "address"
    yield from _filtered_slots(source)


def _address_slots(widget: dict[str, Any]) -> Iterator[tuple[dict[str, Any], str]]:
    """Yield `(holder, key)` for every field of `widget` holding a component address or selector.

    Redaction reads these slots and pinning rewrites them, so the two cannot disagree about
    what a widget references. A slot whose key is missing reads as unset.
    """
    for key in _ADDRESS_KEYS:
        yield widget, key

    # A button widget holds one entry per action it offers, and a chart one group per particle
    # type, each naming its own component.
    for key in ("buttons", "particles"):
        entries = widget.get(key)
        if isinstance(entries, list):
            for entry in entries:
                if isinstance(entry, dict):
                    yield entry, "address"

    yield from _filtered_slots(widget)
    yield from _source_slots(widget.get("source"))
    entries = widget.get("entries")
    if isinstance(entries, list):
        for entry in entries:
            if isinstance(entry, dict):
                yield from _source_slots(entry.get("source"))


def _iter_raw_values(widget: dict[str, Any]) -> Iterator[Any]:
    for holder, key in _address_slots(widget):
        yield holder.get(key)

    # The video widget's `query` field encodes a component address as
    # `@component::queries::name` (or a relative address in place of `@component`). Only the
    # leading address portion is a target, the rest names a query on that component.
    query_value = widget.get("query")
    if isinstance(query_value, str):
        yield query_value.split("::", 1)[0]


def _selector_bases(value: str, scope: Address | None) -> Iterator[Address]:
    """Yield the base component address of each segment of a selector string."""
    try:
        selector = AddressSelector(value).as_absolute(scope)
    except ValueError:
        return

    for segment in selector.segments:
        base = segment.text.split(":", 1)[0]
        if not base.startswith("@"):
            continue

        try:
            address = Address(base)
        except ValueError:
            continue

        # The engine is no component a user can be refused, so it never hides a widget.
        if not address.is_engine:
            yield address


def iter_widget_targets(widget: dict[str, Any], scope: Address | None) -> Iterator[Address]:
    """Yield every component address a widget's configuration references.

    Relative values resolve against `scope`. An empty string refers to the scope itself.
    Values that fail to parse are skipped, redaction is a safety net and must not reject
    payloads that widget models themselves tolerate.
    """
    for value in _iter_raw_values(widget):
        if not isinstance(value, str):
            continue

        if value == "":
            if scope is not None:
                yield scope

            continue

        yield from _selector_bases(value, scope)


def _layout_widget_lists(layout: Any) -> Iterator[list[Any]]:
    """Yield every widget list `layout` holds directly.

    A rows layout is stored as a bare list of rows or as `{"type": "rows", "rows": [...]}`, a
    flex layout as `{"type": "flex", "widgets": [...]}`. Both keys of an object are walked
    whatever its `type` says, so a mislabeled layout cannot hide widgets from redaction.
    """
    rows = layout.get("rows") if isinstance(layout, dict) else layout
    if isinstance(rows, list):
        for row in rows:
            if isinstance(row, dict) and isinstance(widgets := row.get("widgets"), list):
                yield widgets

    if isinstance(layout, dict) and isinstance(widgets := layout.get("widgets"), list):
        yield widgets


def _iter_layout_slots(layout: Any) -> Iterator[tuple[list[Any], int]]:
    """Yield `(widgets, index)` for every widget slot in `layout`, however deeply held.

    Each yielded pair identifies a widget's list and its position, so a caller can read or
    replace the widget in place. A carousel slide and a tab page each hold a layout arranged
    exactly as a workspace's is, so the widgets on one are reached the same way and are subject
    to the same redaction. Only slots holding a dict widget are yielded, malformed layout
    structure and non-dict entries are skipped rather than raised on.
    """
    for widgets in _layout_widget_lists(layout):
        for index, widget in enumerate(widgets):
            if not isinstance(widget, dict):
                continue

            yield widgets, index

            for key in _PAGE_KEYS:
                pages = widget.get(key)
                if not isinstance(pages, list):
                    continue

                for page in pages:
                    if isinstance(page, dict):
                        yield from _iter_layout_slots(page.get("layout"))


def _iter_widget_slots(data: dict[str, Any]) -> Iterator[tuple[list[Any], int]]:
    """Yield `(widgets, index)` for every widget slot anywhere in `data`'s layout."""
    yield from _iter_layout_slots(data.get("layout"))


def redact_workspace_data(
    data: dict[str, Any],
    *,
    scope: Address | None,
    can_view: Callable[[Address], bool],
) -> dict[str, Any]:
    """Return a copy of `data` with denied widgets replaced by restricted stubs.

    A widget is denied when any of its targets fails `can_view`. The stub keeps only the
    widget's identity and layout fields plus `restricted: true`, everything else is stripped.
    """
    result = deepcopy(data)
    for widgets, index in _iter_widget_slots(result):
        widget = widgets[index]
        targets = list(iter_widget_targets(widget, scope))
        if targets and not all(can_view(target) for target in targets):
            widgets[index] = {
                "id": widget.get("id"),
                "type": widget.get("type"),
                "name": "",
                "width": widget.get("width"),
                "restricted": True,
            }

    return result


def _pin(value: Any, scope: Address) -> Any:
    """Resolve one relative address value against `scope`, leaving anything else as it was."""
    if not isinstance(value, str) or value == "":
        return value

    try:
        return str(AddressSelector(value).as_absolute(scope))
    except ValueError:
        return value


def _pin_widget(widget: dict[str, Any], scope: Address) -> None:
    for holder, key in _address_slots(widget):
        if key in holder:
            holder[key] = _pin(holder[key], scope)

    query_value = widget.get("query")
    if isinstance(query_value, str) and "::" in query_value:
        address, rest = query_value.split("::", 1)
        widget["query"] = f"{_pin(address, scope)}::{rest}"


def pin_widget_addresses(data: dict[str, Any], scope: Address) -> dict[str, Any]:
    """Return a copy of `data` with every relative widget address resolved against `scope`.

    A relative address means something only against the placement it was written on, so a
    workspace leaving that placement keeps pointing at the same components once its addresses
    are absolute. An unset or empty address is left as it is, since it stands for whatever
    placement the workspace has rather than for a component. Values that fail to parse are left
    alone.
    """
    result = deepcopy(data)
    for widgets, index in _iter_widget_slots(result):
        _pin_widget(widgets[index], scope)

    return result


def merge_redacted_widgets(
    stored: dict[str, Any],
    incoming: dict[str, Any],
) -> dict[str, Any]:
    """Return a copy of `incoming` with every restricted-stub widget replaced by its stored form.

    A widget carrying `restricted: true` is a redaction stub the caller received on a prior read
    and could not have knowingly edited. Restoring it from `stored` by matching `id` ensures a
    stub can never overwrite a widget's real configuration, whether the caller round-trips a GET
    response unmodified or an attacker crafts a stub for a widget they cannot view. A stub whose
    `id` has no match in `stored` passes through unchanged, since there is nothing to restore it
    from and dropping it or trusting it would both be worse than leaving it alone.
    """
    result = deepcopy(incoming)
    stored_by_id: dict[Any, dict[str, Any]] = {}
    for widgets, index in _iter_widget_slots(stored):
        widget = widgets[index]
        widget_id = widget.get("id")
        if widget_id is not None:
            stored_by_id[widget_id] = widget

    for widgets, index in _iter_widget_slots(result):
        widget = widgets[index]
        if widget.get("restricted") is not True:
            continue

        stored_widget = stored_by_id.get(widget.get("id"))
        if stored_widget is not None:
            widgets[index] = deepcopy(stored_widget)

    return result
