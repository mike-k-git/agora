from collections.abc import AsyncIterator
from typing import NamedTuple

import pytest
import pytest_asyncio
from sqlalchemy import URL, text
from sqlalchemy.exc import ProgrammingError
from sqlalchemy.ext.asyncio import AsyncConnection, AsyncEngine, create_async_engine

from app import models
from app.db import ENGINE_ARGS
from tests.shell import run_alembic


@pytest_asyncio.fixture
async def runtime_engine(runtime_url: URL) -> AsyncIterator[AsyncEngine]:
    engine = create_async_engine(runtime_url, **ENGINE_ARGS)
    try:
        yield engine
    finally:
        await engine.dispose()


async def forbidden(engine: AsyncEngine, sql: str) -> None:
    async with engine.connect() as conn:
        with pytest.raises(ProgrammingError) as exc_info:
            _ = await conn.execute(text(sql))
    assert getattr(exc_info.value.orig, "sqlstate", None) == "42501"


@pytest.mark.parametrize(
    "sql",
    [
        "UPDATE ballot_event SET weight = weight",
        "UPDATE roster_entry SET weight = weight",
        "DELETE FROM motion",
        "INSERT INTO alembic_version (version_num) VALUES ('1')",
    ],
    ids=[
        "update ballot_event.weight",
        "update roster_entry.weight",
        "delete from motion",
        "insert into alembic_version",
    ],
)
async def test_runtime_role_cannot_run(runtime_engine: AsyncEngine, sql: str) -> None:
    await forbidden(runtime_engine, sql)


@pytest.mark.parametrize(
    "sql",
    [
        "UPDATE roster_entry SET user_id = user_id",
        "UPDATE motion SET motion_status = motion_status",
    ],
    ids=["update roster_entry.user_id", "update motion.motion_status"],
)
async def test_runtime_role_can_run(runtime_engine: AsyncEngine, sql: str) -> None:
    async with runtime_engine.connect() as conn:
        _ = await conn.execute(text(sql))


class Matrix(NamedTuple):
    tables: frozenset[tuple[str, str]]
    columns: frozenset[tuple[str, str]]
    default: frozenset[str]


TABLES = frozenset(
    {
        (table_name, privilege_type)
        for table_name in models.Motion.metadata.tables
        for privilege_type in ["SELECT", "INSERT"]
    }
)

PRIVILEGE_SET = Matrix(
    tables=TABLES,
    columns=frozenset({("motion", "motion_status"), ("roster_entry", "user_id")}),
    default=frozenset({"SELECT", "INSERT"}),
)


async def matrix(conn: AsyncConnection, role: str) -> Matrix:
    tables = frozenset(
        tuple(row)
        for row in await conn.execute(
            text(
                "SELECT table_name, privilege_type FROM "
                + "information_schema.role_table_grants WHERE "
                + "grantee = :role AND table_schema = 'public'"
            ),
            {"role": role},
        )
    )
    columns = frozenset(
        tuple(row)
        for row in await conn.execute(
            text(
                "SELECT table_name, column_name FROM "
                + "information_schema.column_privileges WHERE "
                + "grantee = :role AND table_schema = 'public' "
                + "AND privilege_type = 'UPDATE'"
            ),
            {"role": role},
        )
    )

    default_privileges = (
        await conn.execute(
            text(
                "SELECT a.privilege_type FROM pg_default_acl d, "
                + "aclexplode(d.defaclacl) a "
                + "WHERE pg_get_userbyid(d.defaclrole) = current_user "
                + "AND d.defaclnamespace = 'public'::regnamespace "
                + "AND d.defaclobjtype = 'r' "
                + "AND pg_get_userbyid(a.grantee) = :role"
            ),
            {"role": role},
        )
    ).scalars()

    default = frozenset(default_privileges)

    return Matrix(tables=tables, columns=columns, default=default)


async def test_downgrade_keeps_the_grants(
    db_engine: AsyncEngine, runtime_url: URL
) -> None:
    assert runtime_url.username
    async with db_engine.connect() as owner:
        assert await matrix(owner, runtime_url.username) == PRIVILEGE_SET
    await db_engine.dispose()

    try:
        run_alembic("downgrade", "22c26237c613", app_db_user=runtime_url.username)
        async with db_engine.connect() as owner:
            assert await matrix(owner, runtime_url.username) == PRIVILEGE_SET
    finally:
        run_alembic("upgrade", "head", app_db_user=runtime_url.username)


async def old_volume(engine: AsyncEngine, role: str) -> None:
    async with engine.begin() as owner:
        q = owner.dialect.identifier_preparer.quote_identifier(role)
        _ = await owner.execute(
            text(f"GRANT SELECT, INSERT, UPDATE ON ALL TABLES IN SCHEMA public TO {q}")
        )
        _ = await owner.execute(
            text(
                "ALTER DEFAULT PRIVILEGES IN SCHEMA public "
                + f"GRANT SELECT, INSERT, UPDATE ON TABLES TO {q}"
            )
        )
    await engine.dispose()
    run_alembic("stamp", "22c26237c613", app_db_user=role)
    run_alembic("upgrade", "head", app_db_user=role)


async def test_old_volume_upgrades_to_the_grants(
    db_engine: AsyncEngine, runtime_url: URL
) -> None:
    assert runtime_url.username
    await old_volume(db_engine, runtime_url.username)
    async with db_engine.connect() as owner:
        assert await matrix(owner, runtime_url.username) == PRIVILEGE_SET


async def test_later_table_gets_select_and_insert(
    db_engine: AsyncEngine, runtime_url: URL
) -> None:
    assert runtime_url.username
    await old_volume(db_engine, runtime_url.username)
    async with db_engine.connect() as owner:
        _ = await owner.execute(text("CREATE TABLE numbers (num int)"))
        later = {
            privilege_type
            for table_name, privilege_type in (
                await matrix(owner, runtime_url.username)
            ).tables
            if table_name == "numbers"
        }
        assert later == {"SELECT", "INSERT"}


async def test_login_role_as_part_of_runtime_role_holds_the_same_grants(
    db_engine: AsyncEngine, runtime_url: URL
) -> None:
    assert runtime_url.username
    async with db_engine.connect() as owner:
        q = owner.dialect.identifier_preparer.quote_identifier(runtime_url.username)
        _ = await owner.execute(text("CREATE ROLE vault LOGIN"))
        _ = await owner.execute(text(f"GRANT {q} TO vault"))
        assert (
            await owner.execute(
                text(
                    "SELECT has_column_privilege('vault', 'motion', "
                    + "'motion_status', 'UPDATE')"
                )
            )
        ).scalar_one()
        assert (
            await owner.execute(
                text(
                    "SELECT has_column_privilege('vault', 'roster_entry', "
                    + "'user_id', 'UPDATE')"
                )
            )
        ).scalar_one()
        assert not (
            await owner.execute(
                text(
                    "SELECT has_column_privilege('vault', 'ballot_event', "
                    + "'weight', 'UPDATE')"
                )
            )
        ).scalar_one()


async def test_owner_role_has_only_create_db_and_create_role(
    db_engine: AsyncEngine,
) -> None:
    async with db_engine.connect() as owner:
        assert (
            await owner.execute(
                text(
                    "SELECT rolsuper, rolreplication, rolbypassrls, rolcreatedb, "
                    + "rolcreaterole FROM pg_roles WHERE rolname = current_user"
                )
            )
        ).one() == (False, False, False, True, True), (
            "The owner role does not have the expected attributes. Reset the VMS dev "
            + "database: 'docker rm -f agora-vms-db-1 && docker volume rm "
            + "agora_vms-db-data && make dev-detach'"
        )


async def test_owner_role_cannot_run_a_program(db_engine: AsyncEngine) -> None:
    await forbidden(db_engine, "COPY (SELECT 1) TO PROGRAM 'true'")
