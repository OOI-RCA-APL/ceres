import pytest

from ceres import Engine
from ceres.__internal__.app.handlers.user_variables import (
    AssignUserVariableData,
    assign_user_variable,
    delete_user_variable,
    get_user_variable,
    list_user_variables,
)
from ceres.error import NotFoundError, UserVariableChangedError
from ceres.user import User


async def _engine_with_user() -> tuple[Engine, User]:
    engine = Engine()
    await engine.database.migrate()
    user = await engine.database.users.create(
        User.Create(username="alpha", email="alpha@test.com", password="hashed")
    )
    return engine, user


async def test_a_stale_write_answers_the_revision_that_beat_it() -> None:
    engine, user = await _engine_with_user()
    first = await assign_user_variable(
        engine, user.id, "console/workspaces/pinned", AssignUserVariableData(value=["a"])
    )
    await assign_user_variable(
        engine,
        user.id,
        "console/workspaces/pinned",
        AssignUserVariableData(value=["a", "b"], revision=first.revision),
    )

    with pytest.raises(UserVariableChangedError) as raised:
        await assign_user_variable(
            engine,
            user.id,
            "console/workspaces/pinned",
            AssignUserVariableData(value=["c"], revision=first.revision),
        )

    assert raised.value.revision == 2
    stored = await get_user_variable(engine, user.id, "console/workspaces/pinned")
    assert (stored.value, stored.revision) == (["a", "b"], 2)


async def test_a_namespace_lists_and_deletes_by_name() -> None:
    engine, user = await _engine_with_user()
    for name in ["console/workspaces/open", "console/workspaces/recent", "console/zoom"]:
        await assign_user_variable(engine, user.id, name, AssignUserVariableData(value=1))

    listed = await list_user_variables(engine, user.id, "console/workspaces/")
    await delete_user_variable(engine, user.id, "console/zoom")

    assert [variable.name for variable in listed] == [
        "console/workspaces/open",
        "console/workspaces/recent",
    ]
    with pytest.raises(NotFoundError):
        await get_user_variable(engine, user.id, "console/zoom")
    with pytest.raises(NotFoundError):
        await delete_user_variable(engine, user.id, "console/zoom")
