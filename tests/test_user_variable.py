from ceres import Database, User, UserVariable
from tests import testing


async def test_user_variable_user_id_filtering():
    await testing.execute_id_filter_test(UserVariable, "user_id")


async def test_user_variable_name_filtering():
    await testing.execute_string_filter_test(UserVariable, "name")


async def _user(database: Database) -> User:
    await database.migrate()
    return await database.users.create(
        User.Create(username="alpha", email="alpha@example.com", password="hashed")
    )


async def test_a_write_lands_only_on_the_revision_it_read():
    database = Database()
    user = await _user(database)
    variables = database.user_variables

    first = await variables.assign(user.id, "a/b", 1, revision=None)
    late = await variables.assign(user.id, "a/b", 2, revision=None)
    second = await variables.assign(user.id, "a/b", 3, revision=1)
    stale = await variables.assign(user.id, "a/b", 4, revision=1)

    assert (first.written, first.revision) == (True, 1)
    assert (late.written, late.revision) == (False, 1)
    assert (second.written, second.revision) == (True, 2)
    assert (stale.written, stale.revision) == (False, 2)


async def test_every_write_moves_the_revision_read_back_by_prefix():
    database = Database()
    user = await _user(database)
    variables = database.user_variables
    await variables.create(UserVariable.Create(user_id=user.id, name="a/b", value=1))
    await variables.create(UserVariable.Create(user_id=user.id, name="a/b", value=2), upsert=True)
    await variables.create(UserVariable.Create(user_id=user.id, name="ab", value=3))

    stored = await variables.revisions(user.id, "a/", prefix=True)

    assert [(variable.name, variable.value, variable.revision) for variable in stored] == [
        ("a/b", 2, 2)
    ]
