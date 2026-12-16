from ceres import Address, Component
from ceres.engine import Engine


async def test_filter_defaults():
    engine = Engine()
    database = engine.database
    root = Component("root", __with_container__=engine)
    child = Component("child", __with_container__=root)

    assert database.__get_filter_defaults__() == {}
    # The engine's address selects everything, so only the root defaults, which keeps
    # `or` subfilters from short-circuiting against a match-all condition.
    assert engine.__get_filter_defaults__() == {"root": Address.ENGINE}
    assert root.__get_filter_defaults__() == {
        "root": Address("@root"),
        "address": Address("@root").all(),
    }
    assert child.__get_filter_defaults__() == {
        "root": Address("@root.child"),
        "address": Address("@root.child").all(),
    }
