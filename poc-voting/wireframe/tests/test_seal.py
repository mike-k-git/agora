import asyncio
import json
import shutil
import uuid
from decimal import Decimal
from hashlib import sha256
from pathlib import Path

import pytest
from sqlalchemy import select

from app.models import Decision, Outcome

_MISSING = [t for t in ("bash", "jq", "xxd", "sha256sum") if shutil.which(t) is None]

SCRIPT = Path(__file__).parent.parent / "verifier.sh"


@pytest.mark.skipif(bool(_MISSING), reason=f"verifier.sh needs: {', '.join(_MISSING)}")
async def test_receipt_verifier_with_shell_oracle(client, chain, db_session):
    shared_unit = uuid.UUID("d189490f-4895-4926-8422-16e958ef681c")
    coowner_a = uuid.UUID("8aa0c58e-3f4d-4488-a178-68a855dd17fc")
    coowner_b = uuid.UUID("4c97a9dc-6b29-4e79-9a6e-b4c03adb1045")

    single_unit_c = uuid.UUID("1136c45e-d1d8-4ab5-8c67-70b51639e48b")
    user_c = uuid.UUID("fafea134-f720-4834-9855-35a9c2b8cc75")

    single_unit_d = uuid.UUID("b0bc05df-fa78-41b1-a923-0cc13bf1d0f7")
    user_d = uuid.UUID("57496bfd-e18a-44b5-b6a8-b42c7dbe0b0a")

    silent_unit = uuid.UUID("79dfa874-b2ef-4bfa-aa96-ee2504d5023d")
    silent_user = uuid.UUID("5642877f-1a37-4a2c-a9ba-5c3c6502eefa")

    motion_id = uuid.uuid4()

    payload = {
        "id": f"{motion_id!s}",
        "quorum_basis": "headcount",
        "quorum_threshold": "0.7",
        "threshold": "0.5",
        "roster": [
            {
                "user_id": f"{coowner_a!s}",
                "unit_id": f"{shared_unit!s}",
                "weight": "2.5",
            },
            {
                "user_id": f"{coowner_b!s}",
                "unit_id": f"{shared_unit!s}",
                "weight": "2.5",
            },
            {
                "user_id": f"{user_c!s}",
                "unit_id": f"{single_unit_c!s}",
                "weight": "1.0",
            },
            {
                "user_id": f"{user_d!s}",
                "unit_id": f"{single_unit_d!s}",
                "weight": "1.0",
            },
            {
                "user_id": f"{silent_user!s}",
                "unit_id": f"{silent_unit!s}",
                "weight": "1.0",
            },
        ],
    }
    open_motion = await client.post("/motions/open", json=payload)
    assert open_motion.status_code == 200

    casts_coowner_a = await client.post(
        f"/motions/{motion_id!s}/ballots",
        json={"choice": "yes"},
        headers={"X-User-Id": str(coowner_a)},
    )
    assert casts_coowner_a.status_code == 201

    casts_user_c = await client.post(
        f"/motions/{motion_id!s}/ballots",
        json={"choice": "yes"},
        headers={"X-User-Id": str(user_c)},
    )
    assert casts_user_c.status_code == 201

    casts_user_d = await client.post(
        f"/motions/{motion_id!s}/ballots",
        json={"choice": "no"},
        headers={"X-User-Id": str(user_d)},
    )
    assert casts_user_d.status_code == 201

    casts_coowner_b = await client.post(
        f"/motions/{motion_id!s}/ballots",
        json={"choice": "yes"},
        headers={"X-User-Id": str(coowner_b)},
    )
    assert casts_coowner_b.status_code == 200

    seal = await client.post(f"/motions/{motion_id!s}/seal")
    assert seal.status_code == 200, seal.text

    receipt = await client.get(f"/motions/{motion_id!s}/receipt/{single_unit_d!s}")
    assert receipt.status_code == 200

    proc = await asyncio.create_subprocess_exec(
        "bash",
        str(SCRIPT),
        receipt.text,
        stdout=asyncio.subprocess.PIPE,
        stderr=asyncio.subprocess.PIPE,
    )

    out, err = await proc.communicate()
    assert out == b"receipt is verified\n"
    assert proc.returncode == 0, err.decode()

    receipt_data = receipt.json()
    receipt_data["choice"] = "yes"

    proc = await asyncio.create_subprocess_exec(
        "bash",
        str(SCRIPT),
        json.dumps(receipt_data),
        stdout=asyncio.subprocess.PIPE,
        stderr=asyncio.subprocess.PIPE,
    )

    out, err = await proc.communicate()
    assert out == b""
    assert err == b"receipt is malformed\n"
    assert proc.returncode == 1, err.decode()


async def test_full_flow(client, chain, db_session):
    shared_unit = uuid.UUID("d189490f-4895-4926-8422-16e958ef681c")
    coowner_a = uuid.UUID("8aa0c58e-3f4d-4488-a178-68a855dd17fc")
    coowner_b = uuid.UUID("4c97a9dc-6b29-4e79-9a6e-b4c03adb1045")

    single_unit_c = uuid.UUID("1136c45e-d1d8-4ab5-8c67-70b51639e48b")
    user_c = uuid.UUID("fafea134-f720-4834-9855-35a9c2b8cc75")

    single_unit_d = uuid.UUID("b0bc05df-fa78-41b1-a923-0cc13bf1d0f7")
    user_d = uuid.UUID("57496bfd-e18a-44b5-b6a8-b42c7dbe0b0a")

    silent_unit = uuid.UUID("79dfa874-b2ef-4bfa-aa96-ee2504d5023d")
    silent_user = uuid.UUID("5642877f-1a37-4a2c-a9ba-5c3c6502eefa")

    motion_id = uuid.uuid4()

    payload = {
        "id": f"{motion_id!s}",
        "quorum_basis": "headcount",
        "quorum_threshold": "0.7",
        "threshold": "0.5",
        "roster": [
            {
                "user_id": f"{coowner_a!s}",
                "unit_id": f"{shared_unit!s}",
                "weight": "2.5",
            },
            {
                "user_id": f"{coowner_b!s}",
                "unit_id": f"{shared_unit!s}",
                "weight": "2.5",
            },
            {
                "user_id": f"{user_c!s}",
                "unit_id": f"{single_unit_c!s}",
                "weight": "1.0",
            },
            {
                "user_id": f"{user_d!s}",
                "unit_id": f"{single_unit_d!s}",
                "weight": "1.0",
            },
            {
                "user_id": f"{silent_user!s}",
                "unit_id": f"{silent_unit!s}",
                "weight": "1.0",
            },
        ],
    }

    open_motion = await client.post("/motions/open", json=payload)

    assert open_motion.status_code == 200

    casts_coowner_a = await client.post(
        f"/motions/{motion_id!s}/ballots",
        json={"choice": "yes"},
        headers={"X-User-Id": str(coowner_a)},
    )
    assert casts_coowner_a.status_code == 201

    casts_user_c = await client.post(
        f"/motions/{motion_id!s}/ballots",
        json={"choice": "yes"},
        headers={"X-User-Id": str(user_c)},
    )
    assert casts_user_c.status_code == 201

    casts_user_d = await client.post(
        f"/motions/{motion_id!s}/ballots",
        json={"choice": "no"},
        headers={"X-User-Id": str(user_d)},
    )
    assert casts_user_d.status_code == 201

    casts_coowner_b = await client.post(
        f"/motions/{motion_id!s}/ballots",
        json={"choice": "yes"},
        headers={"X-User-Id": str(coowner_b)},
    )
    assert casts_coowner_b.status_code == 200

    seal = await client.post(f"/motions/{motion_id!s}/seal")

    assert seal.status_code == 200, seal.text

    decision = await db_session.scalar(
        select(Decision).where(Decision.motion_id == motion_id)
    )

    assert decision is not None

    assert decision.tally_yes == Decimal("3.5000")
    assert decision.tally_no == Decimal("1.0000")
    assert decision.quorum_met is True
    assert decision.outcome == Outcome.passed

    published_roster = await client.get(f"/motions/{motion_id!s}/roster")

    assert published_roster.status_code == 200

    published_roster_data = published_roster.json()

    published_units = [
        e["unit_id"]
        for e in published_roster_data["entries"]
        if e["unit_id"] == str(shared_unit)
    ]
    assert len(published_units) == 1

    tally = await client.get(f"/motions/{motion_id!s}/tally")

    assert tally.status_code == 200

    tally_data = tally.json()

    assert tally_data.keys() == {
        "motion_id",
        "outcome",
        "tally_yes",
        "tally_no",
        "quorum_met",
        "sealed_root",
        "anchored_tx",
        "sealed_at",
    }

    no_receipt = await client.get(f"/motions/{motion_id!s}/receipt/{silent_unit!s}")

    assert no_receipt.status_code == 404

    receipt = await client.get(f"/motions/{motion_id!s}/receipt/{single_unit_d!s}")

    assert receipt.status_code == 200

    receipt_data = receipt.json()

    leaf = rebuild_leaf(receipt_data)
    built = fold_path(
        leaf,
        receipt_data["leaf_index"],
        receipt_data["leaf_count"],
        [bytes.fromhex(p) for p in receipt_data["merkle_path"]],
    ).hex()

    assert built == receipt_data["signed_root"]["root"]


def node(left: bytes, right: bytes) -> bytes:
    return sha256(b"\x01" + left + right).digest()


def fold_path(
    leaf: bytes, leaf_index: int, leaf_count: int, path: list[bytes]
) -> bytes:
    i = 0
    while leaf_count > 1:
        sibling = leaf_index ^ 1
        if sibling == leaf_count:
            pass
        elif leaf_index % 2 == 0:
            leaf = node(leaf, path[i])
            i += 1
        else:
            leaf = node(path[i], leaf)
            i += 1
        leaf_index //= 2
        leaf_count = (leaf_count + 1) // 2
    return leaf


def commitment(receipt) -> bytes:
    print(receipt)
    u = receipt["unit_id"].encode()
    msg = b"".join([u, bytes.fromhex(receipt["salt"])])
    return sha256(msg).digest()


def rebuild_leaf(receipt) -> bytes:
    return sha256(
        b"\x00"
        + receipt["motion_id"].encode()
        + commitment(receipt)
        + receipt["choice"].encode()
        + receipt["weight"].encode()
    ).digest()
