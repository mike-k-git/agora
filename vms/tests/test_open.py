import asyncio
import uuid
from decimal import Decimal

import pytest
from sqlalchemy import select, update
from sqlalchemy.ext.asyncio import AsyncSession

from app import chain as real_chain
from app.main import app
from app.models import Motion, MotionStatus, QuorumBasis, RosterCommitment, RosterEntry
from tests.auth_helpers import bearer, service_token
from tests.merkle_helpers import (
    node,
    rebuild_roster_leaf,
)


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
async def test_numeric_constraints_on_open(
    client, field_path, value, expected_status, expected_type, chain, auth_keys
):

    payload = {
        "id": f"{uuid.uuid4()!s}",
        "quorum_basis": "headcount",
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
async def test_roster_verifies_against_anchored_root(client, weight, chain, auth_keys):
    motion_id = uuid.uuid4()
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

    leaves = sorted(
        rebuild_roster_leaf(str(motion_id), str(entry["unit_id"]), entry["weight"])
        for entry in roster.json()["entries"]
    )

    anchored_root = await app.state.contract.functions.commitments(
        motion_id.bytes.ljust(32, b"\x00"), 0
    ).call()

    assert len(leaves) == 2
    assert node(leaves[0], leaves[1]) == anchored_root


async def test_same_open_twice(client, auth_keys, chain):
    motion_id = uuid.uuid4()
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

    r = await client.post(
        "/motions/open", json=payload, headers=bearer(service_token())
    )

    assert r.status_code == 200

    r2 = await client.post(
        "/motions/open", json=payload, headers=bearer(service_token())
    )
    assert r2.status_code == 200

    assert r.json() == r2.json()

    logs = await app.state.contract.events.Committed().get_logs(
        from_block=0,
        argument_filters={"subjectId": real_chain.to_subject_id(motion_id)},
    )

    assert len(logs) == 1


async def test_re_open_with_different_roster(client, auth_keys, chain):
    motion_id = uuid.uuid4()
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

    r = await client.post(
        "/motions/open", json=payload, headers=bearer(service_token())
    )

    assert r.status_code == 200

    payload["roster"][0]["weight"] = 3

    r2 = await client.post(
        "/motions/open", json=payload, headers=bearer(service_token())
    )
    assert r2.status_code == 409
    assert r2.json()["detail"] == "motion exists with different roster"

    logs = await app.state.contract.events.Committed().get_logs(
        from_block=0,
        argument_filters={"subjectId": real_chain.to_subject_id(motion_id)},
    )

    assert len(logs) == 1


async def test_re_open_with_different_threshold(client, auth_keys, chain):
    motion_id = uuid.uuid4()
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

    r = await client.post(
        "/motions/open", json=payload, headers=bearer(service_token())
    )

    assert r.status_code == 200

    payload["threshold"] = 0.1

    r2 = await client.post(
        "/motions/open", json=payload, headers=bearer(service_token())
    )
    assert r2.status_code == 409
    assert r2.json()["detail"] == "motion exists with different parameters"

    logs = await app.state.contract.events.Committed().get_logs(
        from_block=0,
        argument_filters={"subjectId": real_chain.to_subject_id(motion_id)},
    )

    assert len(logs) == 1


async def test_crash_recovery(client, auth_keys, chain, db_session: AsyncSession):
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

    payload = {
        "id": f"{motion_id!s}",
        "quorum_basis": "headcount",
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

    logs = await app.state.contract.events.Committed().get_logs(
        from_block=0,
        argument_filters={"subjectId": real_chain.to_subject_id(motion_id)},
    )

    assert len(logs) == 1


async def test_anchor_succeeds_but_receipt_is_lost(
    client, auth_keys, chain, monkeypatch
):
    real_commit = real_chain.commit

    async def anchor_then_die(*args, **kwargs):
        await real_commit(*args, **kwargs)
        raise RuntimeError("receipt lost")

    monkeypatch.setattr(real_chain, "commit", anchor_then_die)

    motion_id = uuid.uuid4()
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

    r = await client.post(
        "/motions/open", json=payload, headers=bearer(service_token())
    )

    assert r.status_code == 200

    logs = await app.state.contract.events.Committed().get_logs(
        from_block=0,
        argument_filters={"subjectId": real_chain.to_subject_id(motion_id)},
    )

    assert len(logs) == 1

    assert r.json()["tx_hash"] == logs[0]["transactionHash"].hex()


async def test_broadcast_fails_then_retry_succeeds(
    client, auth_keys, chain, monkeypatch, db_session: AsyncSession
):
    real_commit = real_chain.commit

    async def die_before_broadcast(*args, **kwargs):
        raise RuntimeError("broadcast fails")

    monkeypatch.setattr(real_chain, "commit", die_before_broadcast)

    motion_id = uuid.uuid4()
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

    r = await client.post(
        "/motions/open", json=payload, headers=bearer(service_token())
    )

    assert r.status_code == 503

    assert r.json()["detail"] == "anchoring did not complete, motion is in 'anchoring'"

    motion = await db_session.get(Motion, motion_id, populate_existing=True)
    assert motion and motion.motion_status == MotionStatus.anchoring

    logs = await app.state.contract.events.Committed().get_logs(
        from_block=0,
        argument_filters={"subjectId": real_chain.to_subject_id(motion_id)},
    )

    assert len(logs) == 0

    monkeypatch.setattr(real_chain, "commit", real_commit)

    r2 = await client.post(
        "/motions/open", json=payload, headers=bearer(service_token())
    )

    assert r2.status_code == 200

    logs = await app.state.contract.events.Committed().get_logs(
        from_block=0,
        argument_filters={"subjectId": real_chain.to_subject_id(motion_id)},
    )
    assert len(logs) == 1

    assert r2.json()["tx_hash"] == logs[0]["transactionHash"].hex()


async def test_proof_row_conflict(
    client, auth_keys, chain, monkeypatch, db_session: AsyncSession
):
    real_commit = real_chain.commit

    async def anchor_then_lose_the_race(
        w3, contract, motion_id, kind, root, key, chain_id, nonce_lock
    ):
        receipt = await real_commit(
            w3, contract, motion_id, kind, root, key, chain_id, nonce_lock=nonce_lock
        )
        db_session.add(
            RosterCommitment(
                motion_id=motion_id,
                merkle_root=root.hex(),
                signature="",
                anchored_tx=receipt["transactionHash"].hex(),
            )
        )
        await db_session.execute(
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

    logs = await app.state.contract.events.Committed().get_logs(
        from_block=0,
        argument_filters={"subjectId": real_chain.to_subject_id(motion_id)},
    )
    assert len(logs) == 1


async def test_proof_row_conflict_different_root(
    client, auth_keys, chain, monkeypatch, db_session: AsyncSession
):
    real_commit = real_chain.commit

    async def anchor_then_lose_the_race(
        w3, contract, motion_id, kind, root, key, chain_id, nonce_lock
    ):
        receipt = await real_commit(
            w3, contract, motion_id, kind, root, key, chain_id, nonce_lock=nonce_lock
        )
        db_session.add(
            RosterCommitment(
                motion_id=motion_id,
                merkle_root=(b"\x00" * 32).hex(),
                signature="",
                anchored_tx=receipt["transactionHash"].hex(),
            )
        )
        await db_session.execute(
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

    r = await client.post(
        "/motions/open", json=payload, headers=bearer(service_token())
    )

    assert r.status_code == 409
    assert r.json()["detail"] == "motion already has a proof row with a different root"


async def test_concurrent_opens_anchor_once(
    client, auth_keys, chain, db_session: AsyncSession
):
    motion_id = uuid.uuid4()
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

    r1, r2 = await asyncio.gather(
        client.post("/motions/open", json=payload, headers=bearer(service_token())),
        client.post("/motions/open", json=payload, headers=bearer(service_token())),
    )

    assert r1.status_code == 200
    assert r2.status_code == 200
    assert r1.json() == r2.json()

    logs = await app.state.contract.events.Committed().get_logs(
        from_block=0,
        argument_filters={"subjectId": real_chain.to_subject_id(motion_id)},
    )
    assert len(logs) == 1

    roster_commitments = (
        await db_session.scalars(
            select(RosterCommitment).where(RosterCommitment.motion_id == motion_id)
        )
    ).all()

    assert len(roster_commitments) == 1


async def test_published_roster_refuses_disagreeing_weights(
    client, auth_keys, chain, db_session: AsyncSession, sessionmaker_factory
):
    motion_id = uuid.uuid4()
    unit_id = uuid.uuid4()
    unit_id2 = uuid.uuid4()
    edited_user = uuid.uuid4()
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
        await editor.execute(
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
