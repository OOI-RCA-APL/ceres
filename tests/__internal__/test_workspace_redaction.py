from copy import deepcopy
from typing import Any

import pytest

from ceres.__internal__.workspace_redaction import (
    iter_widget_targets,
    merge_redacted_widgets,
    pin_widget_addresses,
    redact_workspace_data,
)
from ceres.address import Address


def test_iter_widget_targets_extracts_absolute_button_address() -> None:
    widget = {"id": "w1", "type": "button", "address": "@rig.pump", "width": 60}
    assert list(iter_widget_targets(widget, None)) == [Address("@rig.pump")]


def test_iter_widget_targets_resolves_relative_against_scope() -> None:
    widget = {"id": "w1", "type": "button", "address": "pump", "width": 60}
    assert list(iter_widget_targets(widget, Address("@rig"))) == [Address("@rig.pump")]


def test_iter_widget_targets_empty_relative_is_scope_itself() -> None:
    widget = {"id": "w1", "type": "value", "particleAddress": "", "width": 60}
    assert list(iter_widget_targets(widget, Address("@rig"))) == [Address("@rig")]


def test_iter_widget_targets_reads_chart_particles() -> None:
    widget = {
        "id": "w1",
        "type": "chart",
        "width": 60,
        "particles": [
            {"address": "@rig.pump:all"},
            {"address": "sensor"},
        ],
    }
    assert list(iter_widget_targets(widget, Address("@rig"))) == [
        Address("@rig.pump"),
        Address("@rig.sensor"),
    ]


def test_iter_widget_targets_extracts_video_query_address() -> None:
    widget = {"id": "w1", "type": "video", "query": "@secret::queries::stream", "width": 60}
    assert list(iter_widget_targets(widget, None)) == [Address("@secret")]


def test_iter_widget_targets_resolves_video_query_relative_against_scope() -> None:
    widget = {"id": "w1", "type": "video", "query": "device::queries::stream", "width": 60}
    assert list(iter_widget_targets(widget, Address("@rig"))) == [Address("@rig.device")]


def test_iter_widget_targets_reads_filter_address() -> None:
    widget = {
        "id": "w1",
        "type": "particles",
        "width": 60,
        "filter": {"address": "@rig.pump:descendants"},
    }
    assert list(iter_widget_targets(widget, None)) == [Address("@rig.pump")]


def test_redact_replaces_denied_widget_with_stub() -> None:
    data = {
        "layout": [
            {
                "widgets": [
                    {
                        "id": "w1",
                        "type": "button",
                        "name": "Stop",
                        "address": "@secret.pump",
                        "action": "stop",
                        "width": 60,
                    },
                    {
                        "id": "w2",
                        "type": "button",
                        "name": "Go",
                        "address": "@open.pump",
                        "action": "start",
                        "width": 60,
                    },
                ]
            }
        ]
    }

    redacted = redact_workspace_data(
        data,
        scope=None,
        can_view=lambda address: not str(address).startswith("@secret"),
    )

    stub, kept = redacted["layout"][0]["widgets"]
    assert stub == {"id": "w1", "type": "button", "name": "", "width": 60, "restricted": True}
    assert kept["address"] == "@open.pump"
    # The input is not mutated.
    assert data["layout"][0]["widgets"][0]["action"] == "stop"


def test_redact_keeps_widgets_without_targets() -> None:
    data = {"layout": [{"widgets": [{"id": "w1", "type": "particles", "width": 60}]}]}
    redacted = redact_workspace_data(data, scope=None, can_view=lambda address: False)
    assert redacted["layout"][0]["widgets"][0]["id"] == "w1"
    assert "restricted" not in redacted["layout"][0]["widgets"][0]


def test_merge_redacted_widgets_replaces_stub_with_stored_widget() -> None:
    stored = {
        "layout": [
            {
                "widgets": [
                    {
                        "id": "w1",
                        "type": "button",
                        "name": "Peek",
                        "address": "@secret",
                        "action": "peek",
                        "width": 60,
                    }
                ]
            }
        ]
    }
    incoming = {
        "layout": [
            {
                "widgets": [
                    {"id": "w1", "type": "button", "name": "", "width": 60, "restricted": True}
                ]
            }
        ]
    }

    merged = merge_redacted_widgets(stored, incoming)

    assert merged["layout"][0]["widgets"][0] == stored["layout"][0]["widgets"][0]
    # Neither input is mutated.
    assert incoming["layout"][0]["widgets"][0]["restricted"] is True
    assert "action" not in incoming["layout"][0]["widgets"][0]


def test_merge_redacted_widgets_keeps_unrestricted_incoming_changes() -> None:
    stored = {"layout": [{"widgets": [{"id": "w1", "type": "button", "name": "Old", "width": 60}]}]}
    incoming = {
        "layout": [{"widgets": [{"id": "w1", "type": "button", "name": "New", "width": 60}]}]
    }

    merged = merge_redacted_widgets(stored, incoming)

    assert merged["layout"][0]["widgets"][0]["name"] == "New"


def test_merge_redacted_widgets_leaves_unmatched_stub_untouched() -> None:
    """A stub with no matching stored widget cannot come from real stored config, so it passes
    through unchanged rather than being dropped or trusted.
    """
    stored = {"layout": [{"widgets": []}]}
    incoming = {
        "layout": [
            {
                "widgets": [
                    {"id": "ghost", "type": "button", "name": "", "width": 60, "restricted": True}
                ]
            }
        ]
    }

    merged = merge_redacted_widgets(stored, incoming)

    assert merged["layout"][0]["widgets"][0]["restricted"] is True


def test_merge_redacted_widgets_handles_missing_layout() -> None:
    assert merge_redacted_widgets({}, {}) == {}


def test_iter_widget_targets_reads_every_button_on_a_bar() -> None:
    widget = {
        "id": "w1",
        "type": "button",
        "width": 60,
        "buttons": [
            {"id": "b1", "address": "@rig.pump", "action": "stop"},
            {"id": "b2", "address": "sensor", "action": "start"},
        ],
    }
    assert list(iter_widget_targets(widget, Address("@rig"))) == [
        Address("@rig.pump"),
        Address("@rig.sensor"),
    ]


def test_redact_reaches_a_widget_on_a_carousel_slide() -> None:
    data = {
        "layout": [
            {
                "widgets": [
                    {
                        "id": "w1",
                        "type": "carousel",
                        "width": 120,
                        "slides": [
                            {
                                "id": "s1",
                                "name": "",
                                "layout": [
                                    {
                                        "widgets": [
                                            {
                                                "id": "w2",
                                                "type": "value",
                                                "name": "Pressure",
                                                "particleAddress": "@secret.pump",
                                                "width": 120,
                                            }
                                        ]
                                    }
                                ],
                            }
                        ],
                    }
                ]
            }
        ]
    }

    redacted = redact_workspace_data(
        data,
        scope=None,
        can_view=lambda address: not str(address).startswith("@secret"),
    )

    inside = redacted["layout"][0]["widgets"][0]["slides"][0]["layout"][0]["widgets"][0]
    assert inside == {"id": "w2", "type": "value", "name": "", "width": 120, "restricted": True}


@pytest.mark.parametrize(("kind", "key"), [("tabs", "tabs"), ("section", "pages")])
def test_redact_reaches_a_widget_on_a_page(kind: str, key: str) -> None:
    data = {
        "layout": [
            {
                "widgets": [
                    {
                        "id": "w1",
                        "type": kind,
                        "width": 120,
                        key: [
                            {
                                "id": "t1",
                                "name": "",
                                "layout": [
                                    {
                                        "widgets": [
                                            {
                                                "id": "w2",
                                                "type": "button",
                                                "name": "Stop",
                                                "width": 120,
                                                "buttons": [
                                                    {"id": "b1", "address": "@secret.pump"}
                                                ],
                                            }
                                        ]
                                    }
                                ],
                            }
                        ],
                    }
                ]
            }
        ]
    }

    redacted = redact_workspace_data(
        data,
        scope=None,
        can_view=lambda address: not str(address).startswith("@secret"),
    )

    inside = redacted["layout"][0]["widgets"][0][key][0]["layout"][0]["widgets"][0]
    assert inside == {"id": "w2", "type": "button", "name": "", "width": 120, "restricted": True}


def test_merge_restores_a_stub_held_on_a_carousel_slide() -> None:
    def workspace(inner: dict[str, object]) -> dict[str, object]:
        return {
            "layout": [
                {
                    "widgets": [
                        {
                            "id": "w1",
                            "type": "carousel",
                            "width": 120,
                            "slides": [{"id": "s1", "name": "", "layout": [{"widgets": [inner]}]}],
                        }
                    ]
                }
            ]
        }

    stored = workspace(
        {
            "id": "w2",
            "type": "button",
            "name": "Stop",
            "width": 120,
            "buttons": [{"id": "b1", "address": "@secret.pump", "action": "stop"}],
        }
    )
    incoming = workspace(
        {"id": "w2", "type": "button", "name": "", "width": 120, "restricted": True}
    )

    merged = merge_redacted_widgets(stored, incoming)

    inside = merged["layout"][0]["widgets"][0]["slides"][0]["layout"][0]["widgets"][0]
    assert inside["buttons"] == [{"id": "b1", "address": "@secret.pump", "action": "stop"}]


def test_pin_widget_addresses_resolves_relative_values_at_the_engine_root() -> None:
    data = {
        "layout": [
            {
                "widgets": [
                    {"id": "a", "type": "procedures", "procedureAddress": "rig"},
                    {"id": "b", "type": "button", "address": ""},
                    {"id": "c", "type": "records", "filter": {"address": "all"}},
                ]
            }
        ]
    }

    pinned = pin_widget_addresses(data, Address("@"))

    a, b, c = pinned["layout"][0]["widgets"]
    assert a["procedureAddress"] == "@rig"
    assert b["address"] == ""
    assert c["filter"]["address"] == "@:all"
    assert data["layout"][0]["widgets"][0]["procedureAddress"] == "rig"


def test_pin_widget_addresses_reaches_a_widget_on_a_tab_page() -> None:
    inner = {"id": "inner", "type": "button", "address": "arm"}
    data = {
        "layout": [
            {
                "widgets": [
                    {"id": "tabs", "type": "tabs", "tabs": [{"layout": [{"widgets": [inner]}]}]}
                ]
            }
        ]
    }

    pinned = pin_widget_addresses(data, Address("@rig"))

    page = pinned["layout"][0]["widgets"][0]["tabs"][0]
    assert page["layout"][0]["widgets"][0]["address"] == "@rig.arm"


def test_pin_widget_addresses_leaves_a_default_address_following_the_workspace() -> None:
    data = {
        "layout": [
            {
                "widgets": [
                    {"id": "a", "type": "button", "buttons": [{"address": ""}]},
                    {"id": "b", "type": "procedures", "procedureAddress": None},
                ]
            }
        ]
    }

    pinned = pin_widget_addresses(data, Address("@rig"))

    a, b = pinned["layout"][0]["widgets"]
    assert a["buttons"][0]["address"] == ""
    assert b["procedureAddress"] is None


def in_section(layout: object) -> dict[str, object]:
    """A workspace whose one widget is a section with one page holding `layout`."""
    page = {"id": "p1", "name": "", "layout": layout}
    return {"layout": [{"widgets": [{"id": "s1", "type": "section", "pages": [page]}]}]}


def page_widgets(data: Any) -> Any:
    layout = data["layout"][0]["widgets"][0]["pages"][0]["layout"]
    return layout["widgets"] if layout["type"] == "flex" else layout["rows"][0]["widgets"]


STOP = {"id": "b1", "type": "button", "name": "Stop", "address": "@secret.pump", "action": "stop"}
LEVEL = {"id": "m1", "type": "meter", "name": "Level", "particleAddress": "@secret.tank"}
OPEN = {"id": "b2", "type": "button", "name": "Go", "address": "@open.pump", "action": "go"}


def hides_secrets(address: Address) -> bool:
    return not str(address).startswith("@secret")


@pytest.mark.parametrize(
    "layout",
    [
        {"type": "flex", "widgets": [STOP, LEVEL, OPEN]},
        {"type": "rows", "rows": [{"widgets": [STOP, LEVEL, OPEN]}]},
    ],
)
def test_redact_reaches_widgets_in_a_layout_object(layout: dict[str, object]) -> None:
    redacted = redact_workspace_data(in_section(layout), scope=None, can_view=hides_secrets)

    assert page_widgets(redacted) == [
        {"id": "b1", "type": "button", "name": "", "width": None, "restricted": True},
        {"id": "m1", "type": "meter", "name": "", "width": None, "restricted": True},
        OPEN,
    ]


def test_merge_restores_a_stub_held_in_a_flex_layout() -> None:
    stored = in_section({"type": "flex", "widgets": [STOP]})
    incoming = redact_workspace_data(stored, scope=None, can_view=hides_secrets)

    assert page_widgets(incoming)[0]["restricted"] is True
    assert page_widgets(merge_redacted_widgets(stored, incoming)) == [STOP]


def test_pin_widget_addresses_reaches_a_widget_in_a_flex_layout() -> None:
    data = in_section(
        {"type": "flex", "widgets": [{"id": "b1", "type": "button", "address": "arm"}]}
    )

    assert page_widgets(pin_widget_addresses(data, Address("@rig")))[0]["address"] == "@rig.arm"


def nested_query(address: str) -> list[dict[str, object]]:
    """A query whose one address condition sits two blocks deep."""
    condition = {"id": "c1", "field": "address", "operator": "eq", "value": address}
    level = {"id": "c2", "field": "level", "operator": "ge", "value": "info"}
    inner = {"id": "q2", "op": "or", "children": [level]}
    return [{"id": "q1", "op": "and", "children": [inner, condition]}]


EARLIER_QUERY = [{"id": "c1", "kind": "address", "value": "pump"}, {"kind": "level", "value": "x"}]
"""A query saved before conditions took an operator, naming its field as `kind`."""


RECORDS = {
    "kind": "records",
    "family": "messages",
    "measure": "count",
    "filter": {"address": "pump"},
    "query": nested_query("valve"),
}


@pytest.mark.parametrize(
    ("widget", "targets"),
    [
        ({"type": "files", "component": "pump"}, ["@rig.pump"]),
        ({"type": "logs", "query": nested_query("pump")}, ["@rig.pump"]),
        ({"type": "logs", "query": EARLIER_QUERY}, ["@rig.pump"]),
        (
            {
                "type": "chart",
                "entries": [
                    {"id": "e1", "source": {"kind": "particle", "address": "pump"}},
                    {"id": "e2", "source": {"kind": "component", "address": "@rig.valve"}},
                ],
            },
            ["@rig.pump", "@rig.valve"],
        ),
        ({"type": "meter", "source": RECORDS}, ["@rig.pump", "@rig.valve"]),
    ],
)
def test_iter_widget_targets_reads_sources_and_nested_queries(
    widget: dict[str, Any], targets: list[str]
) -> None:
    assert list(iter_widget_targets(widget, Address("@rig"))) == [
        Address(target) for target in targets
    ]


def test_pin_widget_addresses_reaches_sources_and_nested_queries() -> None:
    meter = {"id": "m1", "type": "meter", "source": deepcopy(RECORDS)}
    chart = {"id": "c1", "type": "chart", "entries": [{"source": {"address": "pump"}}]}
    files = {"id": "f1", "type": "files", "component": "pump"}

    pinned = page_widgets(
        pin_widget_addresses(
            in_section({"type": "flex", "widgets": [meter, chart, files]}), Address("@rig")
        )
    )

    source = pinned[0]["source"]
    assert source["filter"]["address"] == "@rig.pump"
    assert source["query"][0]["children"][1]["value"] == "@rig.valve"
    assert pinned[1]["entries"][0]["source"]["address"] == "@rig.pump"
    assert pinned[2]["component"] == "@rig.pump"
