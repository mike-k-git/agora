import asyncio
import re
import uuid
from copy import deepcopy
from decimal import Decimal
from typing import NoReturn, cast

import pytest
from eth_typing import BlockIdentifier
from eth_utils.address import to_checksum_address
from fastapi import status
from httpx import AsyncClient
from sqlalchemy import select, update
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker
from web3 import AsyncHTTPProvider, AsyncWeb3
from web3.contract import AsyncContract
from web3.exceptions import BadFunctionCallOutput, Web3RPCError
from web3.types import EventData, TxReceipt

from app import chain as real_chain
from app.chain import Commit, Kind, committed_logs, first_block_with
from app.config import settings
from app.deps import get_contract
from app.main import app
from app.models import Motion, MotionStatus, QuorumBasis, RosterCommitment, RosterEntry
from app.signing import sign
from tests.auth_helpers import bearer, service_token
from tests.conftest import LogRanges, commit_stub
from tests.merkle_helpers import rebuild_policy_leaf, rebuild_roster_leaf
from tests.payloads import (
    MotionPayload,
    RosterEntryPayload,
    RosterResponseBody,
    open_motion_payload,
)
from verifier import node


@pytest.mark.parametrize(
    ("field_path", "value", "expected_status", "expected_type"),
    [
        ("weight", "-1", 422, "greater_than"),
        ("weight", "0", 422, "greater_than"),
        ("weight", "0.00005", 422, "decimal_max_places"),
        ("weight", "1234567.8901", 422, "decimal_max_digits"),
        ("threshold", "0", 422, "greater_than"),
        ("threshold", "1.0001", 422, "less_than_equal"),
        ("quorum_threshold", "-0.0001", 422, "greater_than_equal"),
        ("quorum_threshold", "1.0001", 422, "less_than_equal"),
        ("quorum_threshold", "0", 200, ""),
    ],
    ids=[
        "weight-negative",
        "weight-zero",
        "weight-too-many-decimals",
        "weight-too-many-digits",
        "threshold-zero",
        "threshold-gt-1",
        "quorum_threshold-negative",
        "quorum_threshold-gt-1",
        "quorum_threshold-zero-valid",
    ],
)
@pytest.mark.usefixtures("chain")
async def test_numeric_constraints_on_open(
    client: AsyncClient,
    field_path: str,
    value: str,
    expected_status: int,
    expected_type: str,
):

    payload: MotionPayload = {
        "id": f"{uuid.uuid4()!s}",
        "quorum_basis": QuorumBasis.headcount,
        "quorum_threshold": value if field_path == "quorum_threshold" else "0.5",
        "threshold": value if field_path == "threshold" else "0.5",
        "roster": [
            {
                "user_id": f"{uuid.uuid4()!s}",
                "unit_id": f"{uuid.uuid4()!s}",
                "weight": value if field_path == "weight" else "2.5",
            }
        ],
    }

    open_motion = await client.post(
        "/motions/open", json=payload, headers=bearer(service_token())
    )

    assert open_motion.status_code == expected_status
    if expected_status != 200:
        assert open_motion.json()["detail"][0]["type"] == expected_type


@pytest.mark.parametrize(
    ("weight"),
    [("3.3"), ("3.3333"), ("100000"), ("100000.3333")],
    ids=["one-decimal", "four-decimal", "six-integer", "six-integer-four-decimal"],
)
async def test_roster_verifies_against_anchored_root(
    client: AsyncClient, weight: str, contract: AsyncContract
):
    motion_id = uuid.uuid4()
    unit_id = uuid.uuid4()
    unit_id2 = uuid.uuid4()
    payload: MotionPayload = {
        "id": f"{motion_id!s}",
        "quorum_basis": QuorumBasis.headcount,
        "quorum_threshold": "0.5",
        "threshold": "0.5",
        "roster": [
            {
                "user_id": f"{uuid.uuid4()!s}",
                "unit_id": f"{unit_id!s}",
                "weight": weight,
            },
            {
                "user_id": f"{uuid.uuid4()!s}",
                "unit_id": f"{unit_id2!s}",
                "weight": weight,
            },
        ],
    }

    open_motion = await client.post(
        "/motions/open", json=payload, headers=bearer(service_token())
    )
    assert open_motion.status_code == 200

    roster = await client.get(
        f"/motions/{motion_id!s}/roster", headers=bearer(service_token())
    )

    assert roster.status_code == 200

    entries = cast(RosterResponseBody, roster.json())["entries"]

    leaves = [
        rebuild_roster_leaf(str(motion_id), str(entry["unit_id"]), entry["weight"])
        for entry in entries
    ] + [rebuild_policy_leaf(str(motion_id), "0.5000", QuorumBasis.headcount, "0.5000")]

    anchored_root = cast(
        bytes,
        await contract.functions.commitments(
            motion_id.bytes.ljust(32, b"\x00"), 0
        ).call(),
    )

    assert len(leaves) == 3
    a, b, c = sorted(leaves)
    assert node(node(a, b), c) == anchored_root


async def test_same_open_twice(client: AsyncClient, contract: AsyncContract):
    motion_id = uuid.uuid4()
    unit_id = uuid.uuid4()
    unit_id2 = uuid.uuid4()
    payload: MotionPayload = {
        "id": f"{motion_id!s}",
        "quorum_basis": QuorumBasis.headcount,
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

    r = await client.post(
        "/motions/open", json=payload, headers=bearer(service_token())
    )

    assert r.status_code == 200

    r2 = await client.post(
        "/motions/open", json=payload, headers=bearer(service_token())
    )
    assert r2.status_code == 200

    assert r.json() == r2.json()

    logs = await committed_logs(contract, motion_id, from_block=0)

    assert len(logs) == 1


async def test_re_open_with_different_roster(
    client: AsyncClient, contract: AsyncContract
):
    motion_id = uuid.uuid4()
    unit_id = uuid.uuid4()
    unit_id2 = uuid.uuid4()
    payload: MotionPayload = {
        "id": f"{motion_id!s}",
        "quorum_basis": QuorumBasis.headcount,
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

    r = await client.post(
        "/motions/open", json=payload, headers=bearer(service_token())
    )

    assert r.status_code == 200

    payload["roster"][0]["weight"] = "3"

    r2 = await client.post(
        "/motions/open", json=payload, headers=bearer(service_token())
    )
    assert r2.status_code == 409
    assert r2.json()["detail"] == "motion exists with different roster"

    logs = await committed_logs(contract, motion_id, from_block=0)
    assert len(logs) == 1


async def test_re_open_with_different_threshold(
    client: AsyncClient, contract: AsyncContract
):
    motion_id = uuid.uuid4()
    unit_id = uuid.uuid4()
    unit_id2 = uuid.uuid4()
    payload: MotionPayload = {
        "id": f"{motion_id!s}",
        "quorum_basis": QuorumBasis.headcount,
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

    r = await client.post(
        "/motions/open", json=payload, headers=bearer(service_token())
    )

    assert r.status_code == 200

    payload["threshold"] = "0.1"

    r2 = await client.post(
        "/motions/open", json=payload, headers=bearer(service_token())
    )
    assert r2.status_code == 409
    assert r2.json()["detail"] == "motion exists with different parameters"

    logs = await committed_logs(contract, motion_id, from_block=0)
    assert len(logs) == 1


async def test_crash_recovery(
    client: AsyncClient, contract: AsyncContract, db_session: AsyncSession
):
    motion_id = uuid.uuid4()
    unit_id = uuid.uuid4()
    user_id = uuid.uuid4()
    unit_id2 = uuid.uuid4()
    user_id2 = uuid.uuid4()

    motion = Motion(
        id=motion_id,
        threshold=Decimal("0.5"),
        quorum_basis=QuorumBasis.headcount,
        quorum_threshold=Decimal("0.5"),
    )

    db_session.add(motion)
    await db_session.flush()

    entry_1 = RosterEntry(
        motion_id=motion_id,
        user_id=user_id,
        unit_id=unit_id,
        weight=Decimal("2.5"),
    )

    entry_2 = RosterEntry(
        motion_id=motion_id,
        user_id=user_id2,
        unit_id=unit_id2,
        weight=Decimal("1.0"),
    )
    db_session.add(entry_1)
    db_session.add(entry_2)
    await db_session.commit()

    payload: MotionPayload = {
        "id": f"{motion_id!s}",
        "quorum_basis": QuorumBasis.headcount,
        "quorum_threshold": "0.5",
        "threshold": "0.5",
        "roster": [
            {
                "user_id": f"{user_id!s}",
                "unit_id": f"{unit_id!s}",
                "weight": "2.5",
            },
            {
                "user_id": f"{user_id2!s}",
                "unit_id": f"{unit_id2!s}",
                "weight": "1.0000",
            },
        ],
    }

    r = await client.post(
        "/motions/open", json=payload, headers=bearer(service_token())
    )

    assert r.status_code == 200

    logs = await committed_logs(contract, motion_id, from_block=0)
    assert len(logs) == 1


async def test_anchor_succeeds_but_receipt_is_lost(
    client: AsyncClient,
    contract: AsyncContract,
    monkeypatch: pytest.MonkeyPatch,
    log_ranges: LogRanges,
):
    real_commit: Commit = real_chain.commit

    @commit_stub
    async def anchor_then_die(
        w3: AsyncWeb3[AsyncHTTPProvider],
        contract: AsyncContract,
        motion_id: uuid.UUID,
        kind: real_chain.Kind,
        value: bytes,
        private_key: str,
        chain_id: int,
        *,
        nonce_lock: asyncio.Lock,
    ) -> NoReturn:
        _ = await real_commit(
            w3,
            contract,
            motion_id,
            kind,
            value,
            private_key,
            chain_id,
            nonce_lock=nonce_lock,
        )
        raise RuntimeError("receipt lost")

    monkeypatch.setattr(real_chain, "commit", anchor_then_die)

    motion_id = uuid.uuid4()
    unit_id = uuid.uuid4()
    unit_id2 = uuid.uuid4()
    payload: MotionPayload = {
        "id": f"{motion_id!s}",
        "quorum_basis": QuorumBasis.headcount,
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

    r = await client.post(
        "/motions/open", json=payload, headers=bearer(service_token())
    )
    assert r.status_code == 200
    assert len(log_ranges) != 0
    assert all(f == t for f, t in log_ranges), log_ranges
    assert re.fullmatch(r"[0-9a-f]{64}", cast(str, r.json()["tx_hash"]))

    logs = await committed_logs(contract, motion_id, from_block=0)
    assert len(logs) == 1

    assert r.json()["tx_hash"] == logs[0]["transactionHash"].hex()


OTHER_KEY = "0x59c6995e998f97a5a0044966f0945389dc9e86dae88c7a8412f4603b6b78690d"


async def test_open_fails_with_wrong_signature(
    client: AsyncClient, contract: AsyncContract, monkeypatch: pytest.MonkeyPatch
):

    def sign_with_wrong_key(primitive: bytes, _key: str) -> bytes:
        return sign(primitive, OTHER_KEY)

    monkeypatch.setattr("app.routers.motion.sign", sign_with_wrong_key)

    motion_id = uuid.uuid4()
    unit_id = uuid.uuid4()
    unit_id2 = uuid.uuid4()
    payload: MotionPayload = {
        "id": f"{motion_id!s}",
        "quorum_basis": QuorumBasis.headcount,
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

    r = await client.post(
        "/motions/open", json=payload, headers=bearer(service_token())
    )

    assert r.status_code == status.HTTP_500_INTERNAL_SERVER_ERROR
    assert r.json()["detail"] == "could not verify roster digest signature"

    assert (
        await contract.functions.commitments(
            motion_id.bytes.ljust(32, b"\x00"), 0
        ).call()
        == b"\x00" * 32
    )


async def test_broadcast_fails_then_retry_succeeds(
    client: AsyncClient,
    contract: AsyncContract,
    monkeypatch: pytest.MonkeyPatch,
    db_session: AsyncSession,
):
    real_commit: Commit = real_chain.commit

    @commit_stub
    async def die_before_broadcast(*args: object, **kwargs: object) -> NoReturn:
        _ = args
        _ = kwargs
        raise RuntimeError("broadcast fails")

    monkeypatch.setattr(real_chain, "commit", die_before_broadcast)

    motion_id = uuid.uuid4()
    unit_id = uuid.uuid4()
    unit_id2 = uuid.uuid4()
    payload: MotionPayload = {
        "id": f"{motion_id!s}",
        "quorum_basis": QuorumBasis.headcount,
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

    r = await client.post(
        "/motions/open", json=payload, headers=bearer(service_token())
    )

    assert r.status_code == 503

    assert r.json()["detail"] == "anchoring did not complete, motion is in 'anchoring'"

    motion = await db_session.get(Motion, motion_id, populate_existing=True)
    assert motion and motion.motion_status == MotionStatus.anchoring

    logs = await committed_logs(contract, motion_id, from_block=0)
    assert len(logs) == 0

    monkeypatch.setattr(real_chain, "commit", real_commit)

    r2 = await client.post(
        "/motions/open", json=payload, headers=bearer(service_token())
    )

    assert r2.status_code == 200

    logs = await committed_logs(contract, motion_id, from_block=0)
    assert len(logs) == 1

    assert r2.json()["tx_hash"] == logs[0]["transactionHash"].hex()


async def test_proof_row_conflict(
    client: AsyncClient,
    contract: AsyncContract,
    monkeypatch: pytest.MonkeyPatch,
    db_session: AsyncSession,
):
    real_commit: Commit = real_chain.commit

    @commit_stub
    async def anchor_then_lose_the_race(
        w3: AsyncWeb3[AsyncHTTPProvider],
        contract: AsyncContract,
        motion_id: uuid.UUID,
        kind: real_chain.Kind,
        value: bytes,
        private_key: str,
        chain_id: int,
        *,
        nonce_lock: asyncio.Lock,
    ) -> TxReceipt:
        receipt = await real_commit(
            w3,
            contract,
            motion_id,
            kind,
            value,
            private_key,
            chain_id,
            nonce_lock=nonce_lock,
        )
        db_session.add(
            RosterCommitment(
                motion_id=motion_id,
                merkle_root=value.hex(),
                signature="",
                anchored_tx=receipt["transactionHash"].hex(),
                preimage_version=1,
            )
        )
        _ = await db_session.execute(
            update(Motion)
            .where(Motion.id == motion_id)
            .values(motion_status=MotionStatus.open)
        )
        await db_session.commit()
        return receipt

    monkeypatch.setattr(real_chain, "commit", anchor_then_lose_the_race)

    motion_id = uuid.uuid4()
    unit_id = uuid.uuid4()
    unit_id2 = uuid.uuid4()
    payload: MotionPayload = {
        "id": f"{motion_id!s}",
        "quorum_basis": QuorumBasis.headcount,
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

    r = await client.post(
        "/motions/open", json=payload, headers=bearer(service_token())
    )

    assert r.status_code == 200

    proofs = (
        await db_session.scalars(
            select(RosterCommitment).where(RosterCommitment.motion_id == motion_id)
        )
    ).all()

    assert len(proofs) == 1
    assert r.json()["tx_hash"] == proofs[0].anchored_tx

    logs = await committed_logs(contract, motion_id, from_block=0)
    assert len(logs) == 1


@pytest.mark.usefixtures("chain")
async def test_proof_row_conflict_different_root(
    client: AsyncClient,
    monkeypatch: pytest.MonkeyPatch,
    db_session: AsyncSession,
):
    real_commit: Commit = real_chain.commit

    @commit_stub
    async def anchor_then_lose_the_race(
        w3: AsyncWeb3[AsyncHTTPProvider],
        contract: AsyncContract,
        motion_id: uuid.UUID,
        kind: real_chain.Kind,
        value: bytes,
        private_key: str,
        chain_id: int,
        nonce_lock: asyncio.Lock,
    ) -> TxReceipt:
        receipt = await real_commit(
            w3,
            contract,
            motion_id,
            kind,
            value,
            private_key,
            chain_id,
            nonce_lock=nonce_lock,
        )
        db_session.add(
            RosterCommitment(
                motion_id=motion_id,
                merkle_root=(b"\x00" * 32).hex(),
                signature="",
                anchored_tx=receipt["transactionHash"].hex(),
                preimage_version=1,
            )
        )
        _ = await db_session.execute(
            update(Motion)
            .where(Motion.id == motion_id)
            .values(motion_status=MotionStatus.open)
        )
        await db_session.commit()
        return receipt

    monkeypatch.setattr(real_chain, "commit", anchor_then_lose_the_race)

    motion_id = uuid.uuid4()
    unit_id = uuid.uuid4()
    unit_id2 = uuid.uuid4()
    payload: MotionPayload = {
        "id": f"{motion_id!s}",
        "quorum_basis": QuorumBasis.headcount,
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

    r = await client.post(
        "/motions/open", json=payload, headers=bearer(service_token())
    )

    assert r.status_code == 409
    assert (
        r.json()["detail"]
        == "motion already has a proof row with a different commitment"
    )


async def test_concurrent_opens_anchor_once(
    client: AsyncClient, contract: AsyncContract, db_session: AsyncSession
):
    motion_id = uuid.uuid4()
    unit_id = uuid.uuid4()
    unit_id2 = uuid.uuid4()
    payload: MotionPayload = {
        "id": f"{motion_id!s}",
        "quorum_basis": QuorumBasis.headcount,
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

    r1, r2 = await asyncio.gather(
        client.post("/motions/open", json=payload, headers=bearer(service_token())),
        client.post("/motions/open", json=payload, headers=bearer(service_token())),
    )

    assert r1.status_code == 200
    assert r2.status_code == 200
    assert r1.json() == r2.json()

    logs = await committed_logs(contract, motion_id, from_block=0)
    assert len(logs) == 1

    roster_commitments = (
        await db_session.scalars(
            select(RosterCommitment).where(RosterCommitment.motion_id == motion_id)
        )
    ).all()

    assert len(roster_commitments) == 1


@pytest.mark.usefixtures("chain")
async def test_published_roster_refuses_disagreeing_weights(
    client: AsyncClient,
    sessionmaker_factory: async_sessionmaker[AsyncSession],
):
    motion_id = uuid.uuid4()
    unit_id = uuid.uuid4()
    unit_id2 = uuid.uuid4()
    edited_user = uuid.uuid4()
    payload: MotionPayload = {
        "id": f"{motion_id!s}",
        "quorum_basis": QuorumBasis.headcount,
        "quorum_threshold": "0.5",
        "threshold": "0.5",
        "roster": [
            {
                "user_id": f"{uuid.uuid4()!s}",
                "unit_id": f"{unit_id!s}",
                "weight": "2.5",
            },
            {
                "user_id": str(edited_user),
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

    open_motion = await client.post(
        "/motions/open", json=payload, headers=bearer(service_token())
    )
    assert open_motion.status_code == 200

    async with sessionmaker_factory() as editor:
        _ = await editor.execute(
            update(RosterEntry)
            .where(
                RosterEntry.user_id == edited_user, RosterEntry.motion_id == motion_id
            )
            .values(weight=Decimal("2.0000"))
        )
        await editor.commit()

    published_roster = await client.get(
        f"/motions/{motion_id}/roster", headers=bearer(service_token())
    )
    assert published_roster.status_code == 500
    assert published_roster.json()["detail"] == "roster_weights_disagree"


@pytest.mark.usefixtures("chain")
async def test_published_roster_refuses_edited_single_unit_weight(
    client: AsyncClient,
    sessionmaker_factory: async_sessionmaker[AsyncSession],
):
    motion_id = uuid.uuid4()
    unit_id = uuid.uuid4()
    unit_id2 = uuid.uuid4()
    edited_user = uuid.uuid4()
    payload: MotionPayload = {
        "id": f"{motion_id!s}",
        "quorum_basis": QuorumBasis.headcount,
        "quorum_threshold": "0.5",
        "threshold": "0.5",
        "roster": [
            {
                "user_id": f"{uuid.uuid4()!s}",
                "unit_id": f"{unit_id!s}",
                "weight": "2.5",
            },
            {
                "user_id": str(edited_user),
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

    open_motion = await client.post(
        "/motions/open", json=payload, headers=bearer(service_token())
    )
    assert open_motion.status_code == 200

    async with sessionmaker_factory() as editor:
        _ = await editor.execute(
            update(RosterEntry)
            .where(RosterEntry.unit_id == unit_id2, RosterEntry.motion_id == motion_id)
            .values(weight=Decimal("2.0000"))
        )
        await editor.commit()

    published_roster = await client.get(
        f"/motions/{motion_id}/roster", headers=bearer(service_token())
    )
    assert published_roster.status_code == 500
    assert published_roster.json()["detail"] == "rebuilt and provided root do not match"


@pytest.mark.usefixtures("chain")
async def test_published_roster_refuses_disagreeing_signature(
    client: AsyncClient,
    sessionmaker_factory: async_sessionmaker[AsyncSession],
):
    motion_id = uuid.uuid4()
    unit_id = uuid.uuid4()
    unit_id2 = uuid.uuid4()
    edited_user = uuid.uuid4()
    payload: MotionPayload = {
        "id": f"{motion_id!s}",
        "quorum_basis": QuorumBasis.headcount,
        "quorum_threshold": "0.5",
        "threshold": "0.5",
        "roster": [
            {
                "user_id": f"{uuid.uuid4()!s}",
                "unit_id": f"{unit_id!s}",
                "weight": "2.5",
            },
            {
                "user_id": str(edited_user),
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

    open_motion = await client.post(
        "/motions/open", json=payload, headers=bearer(service_token())
    )
    assert open_motion.status_code == 200

    async with sessionmaker_factory() as editor:
        _ = await editor.execute(
            update(RosterCommitment)
            .where(RosterCommitment.motion_id == motion_id)
            .values(preimage_version=2)
        )
        await editor.commit()

    published_roster = await client.get(
        f"/motions/{motion_id}/roster", headers=bearer(service_token())
    )
    assert published_roster.status_code == 500
    assert (
        published_roster.json()["detail"] == "could not verify roster digest signature"
    )


@pytest.mark.usefixtures("chain")
async def test_reopen_422s_on_duplicate_user_unit_pair(
    client: AsyncClient, sessionmaker_factory: async_sessionmaker[AsyncSession]
):
    motion_id, user, unit = uuid.uuid4(), uuid.uuid4(), uuid.uuid4()
    payload = open_motion_payload(
        motion_id, users=(user, uuid.uuid4()), units=(unit, uuid.uuid4())
    )

    first = await client.post(
        "/motions/open", json=payload, headers=bearer(service_token())
    )
    assert first.status_code == status.HTTP_200_OK

    async with sessionmaker_factory() as s:
        rows = (
            await s.scalars(
                select(RosterEntry).where(RosterEntry.motion_id == motion_id)
            )
        ).all()
        before_rows = len(rows)
        before_commit = await s.scalar(
            select(RosterCommitment).where(RosterCommitment.motion_id == motion_id)
        )
        assert before_commit is not None
        before_commit_root, before_commit_tx = (
            before_commit.merkle_root,
            before_commit.anchored_tx,
        )

    replay = deepcopy(payload)
    replay["roster"].append(
        RosterEntryPayload(user_id=str(user), unit_id=str(unit), weight="2.5")
    )

    second = await client.post(
        "/motions/open", json=replay, headers=bearer(service_token())
    )
    assert second.status_code == status.HTTP_422_UNPROCESSABLE_CONTENT
    assert second.json()["detail"] == "duplicate user-unit in roster"

    async with sessionmaker_factory() as s:
        rows = (
            await s.scalars(
                select(RosterEntry).where(RosterEntry.motion_id == motion_id)
            )
        ).all()
        after_rows = len(rows)
        after_commit = await s.scalar(
            select(RosterCommitment).where(RosterCommitment.motion_id == motion_id)
        )
        assert before_rows == after_rows
        assert after_commit is not None
        assert before_commit_root == after_commit.merkle_root
        assert before_commit_tx == after_commit.anchored_tx


async def test_the_read_before_broadcast_fails(
    client: AsyncClient,
    chain: AsyncWeb3[AsyncHTTPProvider],
    db_session: AsyncSession,
    dead_url: str,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr(chain.provider, "endpoint_uri", dead_url)
    motion_id = uuid.uuid4()
    payload = open_motion_payload(
        motion_id,
        users=(uuid.uuid4(), uuid.uuid4()),
        units=(uuid.uuid4(), uuid.uuid4()),
    )
    r = await client.post(
        "/motions/open", json=payload, headers=bearer(service_token())
    )
    assert r.status_code == status.HTTP_503_SERVICE_UNAVAILABLE
    assert r.json()["detail"] == "anchoring did not complete, motion is in 'anchoring'"
    motion_status = await db_session.scalar(
        select(Motion.motion_status).where(Motion.id == motion_id)
    )
    assert motion_status == MotionStatus.anchoring


async def test_the_read_after_a_failed_broadcast_fails(
    client: AsyncClient,
    chain: AsyncWeb3[AsyncHTTPProvider],
    db_session: AsyncSession,
    dead_url: str,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    @commit_stub
    async def cut_then_fail(*args: object, **kwargs: object) -> NoReturn:
        _ = args
        _ = kwargs
        monkeypatch.setattr(chain.provider, "endpoint_uri", dead_url)
        raise RuntimeError("broadcast fails")

    monkeypatch.setattr(real_chain, "commit", cut_then_fail)
    motion_id = uuid.uuid4()
    payload = open_motion_payload(
        motion_id,
        users=(uuid.uuid4(), uuid.uuid4()),
        units=(uuid.uuid4(), uuid.uuid4()),
    )
    r = await client.post(
        "/motions/open", json=payload, headers=bearer(service_token())
    )
    assert r.status_code == status.HTTP_503_SERVICE_UNAVAILABLE
    assert r.json()["detail"] == "anchoring did not complete, motion is in 'anchoring'"
    motion_status = await db_session.scalar(
        select(Motion.motion_status).where(Motion.id == motion_id)
    )
    assert motion_status == MotionStatus.anchoring


async def test_an_address_without_contract_code(
    client: AsyncClient,
    chain: AsyncWeb3[AsyncHTTPProvider],
    contract: AsyncContract,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    no_code_contract = chain.eth.contract(
        address=to_checksum_address("0x70997970C51812dc3A010C7d01b50e0d17dc79C8"),
        abi=contract.abi,
    )
    monkeypatch.setitem(
        app.dependency_overrides, get_contract, lambda: no_code_contract
    )
    motion_id = uuid.uuid4()
    payload = open_motion_payload(
        motion_id,
        users=(uuid.uuid4(), uuid.uuid4()),
        units=(uuid.uuid4(), uuid.uuid4()),
    )
    with pytest.raises(BadFunctionCallOutput, match="is contract deployed"):
        _ = await client.post(
            "/motions/open", json=payload, headers=bearer(service_token())
        )


@pytest.mark.usefixtures("chain")
async def test_a_node_on_another_chain(
    client: AsyncClient,
    monkeypatch: pytest.MonkeyPatch,
    caplog: pytest.LogCaptureFixture,
) -> None:
    monkeypatch.setattr(settings, "chain_id", 1)
    motion_id = uuid.uuid4()
    payload = open_motion_payload(
        motion_id,
        users=(uuid.uuid4(), uuid.uuid4()),
        units=(uuid.uuid4(), uuid.uuid4()),
    )
    with pytest.raises(real_chain.WrongChainError) as exc_info:
        _ = await client.post(
            "/motions/open", json=payload, headers=bearer(service_token())
        )
    assert str(exc_info.value) == "node is on chain 31337, CHAIN_ID is 1"
    failed = [
        rec
        for rec in caplog.records
        if rec.exc_info and rec.exc_info[0] is real_chain.WrongChainError
    ]
    assert len(failed) == 1
    assert f"anchoring failed for motion {motion_id}" in failed[0].getMessage()


@pytest.mark.usefixtures("chain")
async def test_the_chain_id_read_fails_after_a_failed_broadcast(
    client: AsyncClient,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr(settings, "chain_id", 1)
    calls: list[int] = []

    async def failing_read_chain_id(w3: AsyncWeb3[AsyncHTTPProvider]) -> NoReturn:
        _ = w3
        calls.append(1)
        raise TimeoutError

    monkeypatch.setattr(real_chain, "read_chain_id", failing_read_chain_id)
    motion_id = uuid.uuid4()
    payload = open_motion_payload(
        motion_id,
        users=(uuid.uuid4(), uuid.uuid4()),
        units=(uuid.uuid4(), uuid.uuid4()),
    )
    r = await client.post(
        "/motions/open", json=payload, headers=bearer(service_token())
    )
    assert r.status_code == status.HTTP_503_SERVICE_UNAVAILABLE
    assert r.json()["detail"] == "anchoring did not complete, motion is in 'anchoring'"
    assert len(calls) == 1


async def test_open_the_log_read_after_a_failed_broadcast_fails(
    client: AsyncClient,
    chain: AsyncWeb3[AsyncHTTPProvider],
    db_session: AsyncSession,
    dead_url: str,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    real_commit: real_chain.Commit = real_chain.commit

    @commit_stub
    async def anchor_and_die(
        w3: AsyncWeb3[AsyncHTTPProvider],
        contract: AsyncContract,
        motion_id: uuid.UUID,
        kind: real_chain.Kind,
        value: bytes,
        private_key: str,
        chain_id: int,
        *,
        nonce_lock: asyncio.Lock,
    ):
        _ = await real_commit(
            w3,
            contract,
            motion_id,
            kind,
            value,
            private_key,
            chain_id,
            nonce_lock=nonce_lock,
        )
        raise RuntimeError("crash after broadcast, before proof row")

    monkeypatch.setattr(real_chain, "commit", anchor_and_die)

    real_committed_logs = real_chain.committed_logs

    async def failing_committed_logs(
        contract: AsyncContract,
        motion_id: uuid.UUID,
        *,
        kind: Kind | None = None,
        from_block: BlockIdentifier = 0,
        to_block: BlockIdentifier = "latest",
    ) -> list[EventData]:
        monkeypatch.setattr(chain.provider, "endpoint_uri", dead_url)
        return await real_committed_logs(
            contract, motion_id, kind=kind, from_block=from_block, to_block=to_block
        )

    monkeypatch.setattr(real_chain, "committed_logs", failing_committed_logs)
    motion_id = uuid.uuid4()
    payload = open_motion_payload(
        motion_id,
        users=(uuid.uuid4(), uuid.uuid4()),
        units=(uuid.uuid4(), uuid.uuid4()),
    )
    r = await client.post(
        "/motions/open", json=payload, headers=bearer(service_token())
    )
    assert r.status_code == status.HTTP_503_SERVICE_UNAVAILABLE
    assert r.json()["detail"] == "anchoring did not complete, motion is in 'anchoring'"

    motion_status = await db_session.scalar(
        select(Motion.motion_status).where(Motion.id == motion_id)
    )
    assert motion_status == MotionStatus.anchoring


async def test_open_an_rpc_failure_of_the_broadcast_skips_the_chain_id_read(
    client: AsyncClient,
    chain: AsyncWeb3[AsyncHTTPProvider],
    db_session: AsyncSession,
    dead_url: str,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    real_commit: real_chain.Commit = real_chain.commit

    @commit_stub
    async def cut_then_commit(
        w3: AsyncWeb3[AsyncHTTPProvider],
        contract: AsyncContract,
        motion_id: uuid.UUID,
        kind: real_chain.Kind,
        value: bytes,
        private_key: str,
        chain_id: int,
        *,
        nonce_lock: asyncio.Lock,
    ):
        monkeypatch.setattr(chain.provider, "endpoint_uri", dead_url)
        return await real_commit(
            w3,
            contract,
            motion_id,
            kind,
            value,
            private_key,
            chain_id,
            nonce_lock=nonce_lock,
        )

    monkeypatch.setattr(real_chain, "commit", cut_then_commit)

    calls: list[int] = []

    async def count_read_chain_id(w3: AsyncWeb3[AsyncHTTPProvider]) -> int:
        _ = w3
        calls.append(1)
        return settings.chain_id

    monkeypatch.setattr(real_chain, "read_chain_id", count_read_chain_id)

    motion_id = uuid.uuid4()
    payload = open_motion_payload(
        motion_id,
        users=(uuid.uuid4(), uuid.uuid4()),
        units=(uuid.uuid4(), uuid.uuid4()),
    )

    r = await client.post(
        "/motions/open", json=payload, headers=bearer(service_token())
    )
    assert r.status_code == status.HTTP_503_SERVICE_UNAVAILABLE
    assert r.json()["detail"] == "anchoring did not complete, motion is in 'anchoring'"

    motion_status = await db_session.scalar(
        select(Motion.motion_status).where(Motion.id == motion_id)
    )
    assert motion_status == MotionStatus.anchoring
    assert len(calls) == 0


async def test_open_an_rpc_failure_in_the_search_returns_503(
    chain: AsyncWeb3[AsyncHTTPProvider],
    client: AsyncClient,
    monkeypatch: pytest.MonkeyPatch,
    dead_url: str,
    db_session: AsyncSession,
):
    real_commit: Commit = real_chain.commit

    @commit_stub
    async def anchor_then_die(
        w3: AsyncWeb3[AsyncHTTPProvider],
        contract: AsyncContract,
        motion_id: uuid.UUID,
        kind: real_chain.Kind,
        value: bytes,
        private_key: str,
        chain_id: int,
        *,
        nonce_lock: asyncio.Lock,
    ) -> NoReturn:
        _ = await real_commit(
            w3,
            contract,
            motion_id,
            kind,
            value,
            private_key,
            chain_id,
            nonce_lock=nonce_lock,
        )
        raise RuntimeError("receipt lost")

    monkeypatch.setattr(real_chain, "commit", anchor_then_die)

    async def failing_first_block_with(
        w3: AsyncWeb3[AsyncHTTPProvider],
        contract: AsyncContract,
        motion_id: uuid.UUID,
        kind: Kind,
        low: int,
        high: int,
    ) -> int:
        monkeypatch.setattr(chain.provider, "endpoint_uri", dead_url)
        return await first_block_with(w3, contract, motion_id, kind, low, high)

    monkeypatch.setattr(real_chain, "first_block_with", failing_first_block_with)

    motion_id = uuid.uuid4()
    payload = open_motion_payload(
        motion_id,
        users=(uuid.uuid4(), uuid.uuid4()),
        units=(uuid.uuid4(), uuid.uuid4()),
    )
    r = await client.post(
        "/motions/open", json=payload, headers=bearer(service_token())
    )
    assert r.status_code == status.HTTP_503_SERVICE_UNAVAILABLE
    assert r.json()["detail"] == "anchoring did not complete, motion is in 'anchoring'"

    motion_status = await db_session.scalar(
        select(Motion.motion_status).where(Motion.id == motion_id)
    )
    assert motion_status and motion_status == MotionStatus.anchoring


@pytest.mark.usefixtures("chain")
async def test_open_a_node_error_in_the_search_returns_503(
    client: AsyncClient,
    monkeypatch: pytest.MonkeyPatch,
    caplog: pytest.LogCaptureFixture,
):
    real_commit: Commit = real_chain.commit

    @commit_stub
    async def anchor_then_die(
        w3: AsyncWeb3[AsyncHTTPProvider],
        contract: AsyncContract,
        motion_id: uuid.UUID,
        kind: real_chain.Kind,
        value: bytes,
        private_key: str,
        chain_id: int,
        *,
        nonce_lock: asyncio.Lock,
    ) -> NoReturn:
        _ = await real_commit(
            w3,
            contract,
            motion_id,
            kind,
            value,
            private_key,
            chain_id,
            nonce_lock=nonce_lock,
        )
        raise RuntimeError("receipt lost")

    monkeypatch.setattr(real_chain, "commit", anchor_then_die)

    calls: list[int] = []

    async def read_commitment_only_once(
        w3: AsyncWeb3[AsyncHTTPProvider],
        contract: AsyncContract,
        motion_id: uuid.UUID,
        kind: Kind,
        block: int,
    ) -> bytes:
        if calls:
            raise Web3RPCError("second read commitment fails")
        calls.append(1)
        return await real_chain.read_commitment(w3, contract, motion_id, kind, block)

    monkeypatch.setattr(real_chain, "read_commitment", read_commitment_only_once)

    motion_id = uuid.uuid4()
    payload = open_motion_payload(
        motion_id,
        users=(uuid.uuid4(), uuid.uuid4()),
        units=(uuid.uuid4(), uuid.uuid4()),
    )
    r = await client.post(
        "/motions/open", json=payload, headers=bearer(service_token())
    )
    assert r.status_code == status.HTTP_503_SERVICE_UNAVAILABLE
    assert r.json()["detail"] == "anchoring did not complete, motion is in 'anchoring'"
    assert f"storage read failed read for motion {motion_id} at block " in caplog.text
