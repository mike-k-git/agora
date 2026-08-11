import asyncio
import uuid
from copy import deepcopy

from tests.auth_helpers import bearer, service_token


async def test_concurrent_anchors_do_not_share_a_nonce(
    chain, monkeypatch, client, auth_keys
):
    real_count = chain.eth.get_transaction_count

    async def slow_count(*args, **kwargs):
        nonce = await real_count(*args, **kwargs)
        await asyncio.sleep(0.2)
        return nonce

    monkeypatch.setattr(chain.eth, "get_transaction_count", slow_count)

    motion_id = uuid.uuid4()
    motion_id2 = uuid.uuid4()
    unit_id = uuid.uuid4()
    unit_id2 = uuid.uuid4()
    payload = {
        "id": f"{motion_id!s}",
        "quorum_basis": "headcount",
        "quorum_threshold": "0.5",
        "threshold": "0.5",
        "roster": [
            {
                "user_id": f"{uuid.uuid4()!s}",
                "unit_id": f"{unit_id!s}",
                "weight": "2.5",
            },
            {
                "user_id": f"{uuid.uuid4()!s}",
                "unit_id": f"{unit_id2!s}",
                "weight": "1.0000",
            },
        ],
    }
    payload2 = deepcopy(payload)
    payload2["id"] = f"{motion_id2!s}"

    r1, r2 = await asyncio.gather(
        client.post("/motions/open", json=payload, headers=bearer(service_token())),
        client.post("/motions/open", json=payload2, headers=bearer(service_token())),
    )

    assert r1.status_code == 200
    assert r2.status_code == 200
    assert r1.json()["tx_hash"] != r2.json()["tx_hash"]
