import asyncio
import json
import shutil
import uuid
from datetime import UTC, datetime
from decimal import Decimal
from pathlib import Path

import pytest
from sqlalchemy import select, update
from sqlalchemy.ext.asyncio import AsyncSession

from app import chain as real_chain
from app.main import app
from app.models import Decision, Motion, MotionStatus, Outcome, RosterCommitment
from app.queries import get_live_ballots, lock_motion
from tests.auth_helpers import bearer, service_token, user_token
from tests.merkle_helpers import fold_path, rebuild_leaf

_MISSING = [t for t in ("bash", "jq", "xxd", "sha256sum") if shutil.which(t) is None]

SCRIPT = Path(__file__).parent.parent / "verifier.sh"


@pytest.mark.skipif(bool(_MISSING), reason=f"verifier.sh needs: {', '.join(_MISSING)}")
async def test_receipt_verifier_with_shell_oracle(client, chain, db_session, auth_keys):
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
    open_motion = await client.post(
        "/motions/open", json=payload, headers=bearer(service_token())
    )
    assert open_motion.status_code == 200

    casts_coowner_a = await client.post(
        f"/motions/{motion_id!s}/ballots",
        json={"choice": "yes"},
        headers=bearer(user_token(coowner_a)),
    )
    assert casts_coowner_a.status_code == 201

    casts_user_c = await client.post(
        f"/motions/{motion_id!s}/ballots",
        json={"choice": "yes"},
        headers=bearer(user_token(user_c)),
    )
    assert casts_user_c.status_code == 201

    casts_user_d = await client.post(
        f"/motions/{motion_id!s}/ballots",
        json={"choice": "no"},
        headers=bearer(user_token(user_d)),
    )
    assert casts_user_d.status_code == 201

    casts_coowner_b = await client.post(
        f"/motions/{motion_id!s}/ballots",
        json={"choice": "yes"},
        headers=bearer(user_token(coowner_b)),
    )
    assert casts_coowner_b.status_code == 200

    seal = await client.post(
        f"/motions/{motion_id!s}/seal", headers=bearer(service_token())
    )
    assert seal.status_code == 200, seal.text

    receipt = await client.get(
        f"/motions/{motion_id!s}/receipt/{single_unit_d!s}",
        headers=bearer(service_token()),
    )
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


async def test_full_flow(client, chain, db_session, auth_keys):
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

    open_motion = await client.post(
        "/motions/open", json=payload, headers=bearer(service_token())
    )

    assert open_motion.status_code == 200

    casts_coowner_a = await client.post(
        f"/motions/{motion_id!s}/ballots",
        json={"choice": "yes"},
        headers=bearer(user_token(coowner_a)),
    )
    assert casts_coowner_a.status_code == 201

    casts_user_c = await client.post(
        f"/motions/{motion_id!s}/ballots",
        json={"choice": "yes"},
        headers=bearer(user_token(user_c)),
    )
    assert casts_user_c.status_code == 201

    casts_user_d = await client.post(
        f"/motions/{motion_id!s}/ballots",
        json={"choice": "no"},
        headers=bearer(user_token(user_d)),
    )
    assert casts_user_d.status_code == 201

    casts_coowner_b = await client.post(
        f"/motions/{motion_id!s}/ballots",
        json={"choice": "yes"},
        headers=bearer(user_token(coowner_b)),
    )
    assert casts_coowner_b.status_code == 200

    seal = await client.post(
        f"/motions/{motion_id!s}/seal", headers=bearer(service_token())
    )

    assert seal.status_code == 200, seal.text

    decision = await db_session.scalar(
        select(Decision).where(Decision.motion_id == motion_id)
    )

    assert decision is not None

    assert decision.tally_yes == Decimal("3.5000")
    assert decision.tally_no == Decimal("1.0000")
    assert decision.quorum_met is True
    assert decision.outcome == Outcome.passed

    published_roster = await client.get(
        f"/motions/{motion_id!s}/roster", headers=bearer(service_token())
    )

    assert published_roster.status_code == 200

    published_roster_data = published_roster.json()

    published_units = [
        e["unit_id"]
        for e in published_roster_data["entries"]
        if e["unit_id"] == str(shared_unit)
    ]
    assert len(published_units) == 1

    tally = await client.get(
        f"/motions/{motion_id!s}/tally", headers=bearer(service_token())
    )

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

    no_receipt = await client.get(
        f"/motions/{motion_id!s}/receipt/{silent_unit!s}",
        headers=bearer(service_token()),
    )

    assert no_receipt.status_code == 404

    receipt = await client.get(
        f"/motions/{motion_id!s}/receipt/{single_unit_d!s}",
        headers=bearer(service_token()),
    )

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


async def test_interleave_seal(
    make_motion, sessionmaker_factory, client, chain, db_session, auth_keys
):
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

    open_motion = await client.post(
        "/motions/open", json=payload, headers=bearer(service_token())
    )

    assert open_motion.status_code == 200

    casts_coowner_a = await client.post(
        f"/motions/{motion_id!s}/ballots",
        json={"choice": "yes"},
        headers=bearer(user_token(coowner_a)),
    )
    assert casts_coowner_a.status_code == 201

    casts_user_c = await client.post(
        f"/motions/{motion_id!s}/ballots",
        json={"choice": "yes"},
        headers=bearer(user_token(user_c)),
    )
    assert casts_user_c.status_code == 201

    async with sessionmaker_factory() as s1:
        motion_s1 = await lock_motion(motion_id=motion_id, session=s1)
        motion_s1.motion_status = MotionStatus.sealing

        task = asyncio.create_task(
            client.post(
                f"/motions/{motion_s1.id!s}/ballots",
                json={"choice": "yes"},
                headers=bearer(user_token(user_d)),
            )
        )

        task_2 = asyncio.create_task(
            client.delete(
                f"/motions/{motion_s1.id!s}/ballots",
                headers=bearer(user_token(user_c)),
            )
        )

        # tasks wait here on the motion row's FOR UPDATE, held by s1. each first
        # takes FOR SHARE on its own roster row in get_voter_entry, which conflicts
        # with nothing here, and holds it for the whole wait. this only proves there
        # is blocking. the 409 response below proves the ballot/withdraw was
        # rejected, not just delayed.

        await asyncio.sleep(0.2)
        assert not task.done()
        assert not task_2.done()

        await s1.commit()

        resp = await task
        assert resp.status_code == 409

        resp_2 = await task_2
        assert resp_2.status_code == 409

        seal = await client.post(
            f"/motions/{motion_s1.id!s}/seal", headers=bearer(service_token())
        )

        assert seal.status_code == 200

        no_receipt = await client.get(
            f"/motions/{motion_s1.id!s}/receipt/{single_unit_d!s}",
            headers=bearer(service_token()),
        )

        assert no_receipt.status_code == 404

        receipt = await client.get(
            f"/motions/{motion_s1.id!s}/receipt/{single_unit_c!s}",
            headers=bearer(service_token()),
        )

        assert receipt.status_code == 200
        assert receipt.json()["choice"] == "yes"

        assert len(await get_live_ballots(motion_id, db_session)) == 2


async def test_seal_twice(client, auth_keys, chain):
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
        f"/motions/{motion_id!s}/seal", headers=bearer(service_token())
    )
    assert r2.status_code == 200

    r3 = await client.post(
        f"/motions/{motion_id!s}/seal", headers=bearer(service_token())
    )
    assert r3.status_code == 200

    logs = await app.state.contract.events.Committed().get_logs(
        from_block=0,
        argument_filters={"subjectId": real_chain.to_subject_id(motion_id)},
    )

    assert r2.json() == r3.json()
    assert len(logs) == 2
    assert sorted([logs[0]["args"]["kind"], logs[1]["args"]["kind"]]) == [
        real_chain.Kind.ROSTER_ROOT,
        real_chain.Kind.SEALED_ROOT,
    ]


async def test_crash_between_sealing_and_anchor(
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

    r = await client.post(
        "/motions/open", json=payload, headers=bearer(service_token())
    )

    assert r.status_code == 200

    await db_session.execute(
        update(Motion)
        .where(Motion.id == motion_id)
        .values(motion_status=MotionStatus.sealing)
    )
    await db_session.commit()

    r2 = await client.post(
        f"/motions/{motion_id!s}/seal", headers=bearer(service_token())
    )
    assert r2.status_code == 200

    logs = await app.state.contract.events.Committed().get_logs(
        from_block=0,
        argument_filters={"subjectId": real_chain.to_subject_id(motion_id)},
    )

    assert len(logs) == 2
    assert sorted([logs[0]["args"]["kind"], logs[1]["args"]["kind"]]) == [
        real_chain.Kind.ROSTER_ROOT,
        real_chain.Kind.SEALED_ROOT,
    ]

    r3 = await client.get(
        f"/motions/{motion_id!s}/tally", headers=bearer(service_token())
    )

    assert r3.status_code == 200
    assert r3.json()["motion_id"] == str(motion_id)
    assert r3.json()["outcome"] == Outcome.no_quorum
    assert r2.json()["tx_hash"] == r3.json()["anchored_tx"]


async def test_anchor_succeeds_but_receipt_is_lost(
    client, chain, monkeypatch, auth_keys
):
    real_commit = real_chain.commit

    async def anchor_then_die(*args, **kwargs):
        await real_commit(*args, **kwargs)
        raise RuntimeError("receipt lost")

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

    monkeypatch.setattr(real_chain, "commit", anchor_then_die)

    r2 = await client.post(
        f"/motions/{motion_id!s}/seal", headers=bearer(service_token())
    )
    assert r2.status_code == 200

    logs = await app.state.contract.events.Committed().get_logs(
        from_block=0,
        argument_filters={"subjectId": real_chain.to_subject_id(motion_id)},
    )

    assert len(logs) == 2
    assert sorted([logs[0]["args"]["kind"], logs[1]["args"]["kind"]]) == [
        real_chain.Kind.ROSTER_ROOT,
        real_chain.Kind.SEALED_ROOT,
    ]

    sealed_log = next(
        log for log in logs if log["args"]["kind"] == real_chain.Kind.SEALED_ROOT
    )
    assert r2.json()["tx_hash"] == sealed_log["transactionHash"].hex()


async def test_broadcast_fails_then_retry_succeeds(
    client, auth_keys, chain, monkeypatch, db_session
):
    real_commit = real_chain.commit

    async def die_before_broadcast(*args, **kwargs):
        raise RuntimeError("broadcast fails")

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

    monkeypatch.setattr(real_chain, "commit", die_before_broadcast)

    r2 = await client.post(
        f"/motions/{motion_id!s}/seal", headers=bearer(service_token())
    )
    assert r2.status_code == 503
    assert r2.json()["detail"] == "anchoring did not complete, motion is in 'sealing'"

    motion = await db_session.get(Motion, motion_id, populate_existing=True)
    assert motion.motion_status == MotionStatus.sealing

    logs = await app.state.contract.events.Committed().get_logs(
        from_block=0,
        argument_filters={"subjectId": real_chain.to_subject_id(motion_id)},
    )

    assert len(logs) == 1
    assert logs[0]["args"]["kind"] == real_chain.Kind.ROSTER_ROOT

    monkeypatch.setattr(real_chain, "commit", real_commit)

    r3 = await client.post(
        f"/motions/{motion_id!s}/seal", headers=bearer(service_token())
    )
    assert r3.status_code == 200

    logs = await app.state.contract.events.Committed().get_logs(
        from_block=0,
        argument_filters={"subjectId": real_chain.to_subject_id(motion_id)},
    )

    assert len(logs) == 2
    assert sorted([logs[0]["args"]["kind"], logs[1]["args"]["kind"]]) == [
        real_chain.Kind.ROSTER_ROOT,
        real_chain.Kind.SEALED_ROOT,
    ]

    sealed_log = next(
        log for log in logs if log["args"]["kind"] == real_chain.Kind.SEALED_ROOT
    )
    assert r3.json()["tx_hash"] == sealed_log["transactionHash"].hex()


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
        roster_commitment_id = await db_session.scalar(
            select(RosterCommitment.id).where(RosterCommitment.motion_id == motion_id)
        )
        db_session.add(
            Decision(
                motion_id=motion_id,
                roster_commitment_id=roster_commitment_id,
                outcome=Outcome.passed,
                tally_yes=Decimal("12"),
                tally_no=Decimal("31"),
                quorum_met=True,
                sealed_root=root.hex(),
                anchored_tx=receipt["transactionHash"].hex(),
                sealed_at=datetime.now(UTC),
                signature="",
            )
        )
        await db_session.execute(
            update(Motion)
            .where(Motion.id == motion_id)
            .values(motion_status=MotionStatus.sealed)
        )
        await db_session.commit()
        return receipt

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

    monkeypatch.setattr(real_chain, "commit", anchor_then_lose_the_race)

    r2 = await client.post(
        f"/motions/{motion_id!s}/seal", headers=bearer(service_token())
    )
    assert r2.status_code == 200

    logs = await app.state.contract.events.Committed().get_logs(
        from_block=0,
        argument_filters={"subjectId": real_chain.to_subject_id(motion_id)},
    )

    assert len(logs) == 2
    assert sorted([logs[0]["args"]["kind"], logs[1]["args"]["kind"]]) == [
        real_chain.Kind.ROSTER_ROOT,
        real_chain.Kind.SEALED_ROOT,
    ]

    sealed_log = next(
        log for log in logs if log["args"]["kind"] == real_chain.Kind.SEALED_ROOT
    )
    assert r2.json()["tx_hash"] == sealed_log["transactionHash"].hex()

    decisions = (
        await db_session.scalars(
            select(Decision).where(Decision.motion_id == motion_id)
        )
    ).all()

    assert len(decisions) == 1
    assert decisions[0].outcome == Outcome.passed
    assert decisions[0].tally_yes == Decimal("12")


async def test_concurrent_seals_anchor_once(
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

    r1 = await client.post(
        "/motions/open", json=payload, headers=bearer(service_token())
    )
    assert r1.status_code == 200

    r2, r3 = await asyncio.gather(
        client.post(f"/motions/{motion_id!s}/seal", headers=bearer(service_token())),
        client.post(f"/motions/{motion_id!s}/seal", headers=bearer(service_token())),
    )

    assert r2.status_code == r3.status_code == 200
    assert r2.json() == r3.json()

    logs = await app.state.contract.events.Committed().get_logs(
        from_block=0,
        argument_filters={"subjectId": real_chain.to_subject_id(motion_id)},
    )

    sealed_logs = [
        log for log in logs if log["args"]["kind"] == real_chain.Kind.SEALED_ROOT
    ]
    assert len(sealed_logs) == 1

    decisions = (
        await db_session.scalars(
            select(Decision).where(Decision.motion_id == motion_id)
        )
    ).all()

    assert len(decisions) == 1
