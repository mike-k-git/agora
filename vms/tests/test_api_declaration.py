from fastapi import status
from httpx import AsyncClient

from app.main import app


def test_served_version_matches_the_declaration():
    assert app.version == "0.3.0"


async def test_retired_withdrawal_path_is_405(client: AsyncClient):
    r = await client.delete("/motions/849f5413-7c0d-4e9c-8240-62e7dbcb36ab/ballots")
    assert r.status_code == status.HTTP_405_METHOD_NOT_ALLOWED
