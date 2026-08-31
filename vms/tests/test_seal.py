import asyncio
import contextlib
import json
import secrets
import shutil
import time
import uuid
from datetime import UTC, datetime
from decimal import Decimal
from pathlib import Path
from typing import NoReturn, cast

import httpx
import pytest
from eth_utils.address import to_checksum_address
from fastapi import status
from httpx import AsyncClient
from sqlalchemy import delete, insert, select, update
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker
from web3 import AsyncHTTPProvider, AsyncWeb3
from web3.contract import AsyncContract
from web3.exceptions import BadFunctionCallOutput
from web3.types import TxReceipt

from app import chain as real_chain
from app.config import ANCHOR_READ_TIMEOUT_SECONDS
from app.deps import get_contract
from app.main import app
from app.merkle import merkle_root
from app.models import (
    Decision,
    Motion,
    MotionStatus,
    Outcome,
    QuorumBasis,
    RosterCommitment,
    RosterEntry,
)
from app.queries import get_live_ballots, lock_motion
from app.schemas import CastChoice
from tests.auth_helpers import bearer, service_token, user_token
from tests.conftest import MakeMotion, commit_stub
from tests.merkle_helpers import fold_path, rebuild_leaf, rebuild_roster_leaf
from tests.payloads import (
    DEFAULT_QUORUM_THRESHOLD,
    DEFAULT_THRESHOLD,
    MotionPayload,
    ReceiptResponseBody,
    RosterEntryPayload,
    RosterResponseBody,
    TallyResponseBody,
)

_MISSING = [t for t in ("bash", "jq", "xxd", "sha256sum") if shutil.which(t) is None]

SCRIPT = Path(__file__).parent.parent / "verifier.sh"

SHARED_UNIT = uuid.UUID("d189490f-4895-4926-8422-16e958ef681c")
COOWNER_A = uuid.UUID("8aa0c58e-3f4d-4488-a178-68a855dd17fc")
COOWNER_B = uuid.UUID("4c97a9dc-6b29-4e79-9a6e-b4c03adb1045")
SINGLE_UNIT_C = uuid.UUID("1136c45e-d1d8-4ab5-8c67-70b51639e48b")
USER_C = uuid.UUID("fafea134-f720-4834-9855-35a9c2b8cc75")
SINGLE_UNIT_D = uuid.UUID("b0bc05df-fa78-41b1-a923-0cc13bf1d0f7")
USER_D = uuid.UUID("57496bfd-e18a-44b5-b6a8-b42c7dbe0b0a")
SILENT_UNIT = uuid.UUID("79dfa874-b2ef-4bfa-aa96-ee2504d5023d")
SILENT_USER = uuid.UUID("5642877f-1a37-4a2c-a9ba-5c3c6502eefa")


@pytest.mark.skipif(bool(_MISSING), reason=f"verifier.sh needs: {', '.join(_MISSING)}")
async def test_receipt_verifier_with_shell_oracle(
    client: AsyncClient, chain: AsyncWeb3[AsyncHTTPProvider]
):
    _ = chain
    motion_id = uuid.uuid4()

    payload = {
        "id": f"{motion_id}",
        "quorum_basis": "headcount",
        "quorum_threshold": "0.7",
        "threshold": "0.5",
        "roster": [
            {
                "user_id": str(COOWNER_A),
                "unit_id": str(SHARED_UNIT),
                "weight": "2.5",
            },
            {
                "user_id": str(COOWNER_B),
                "unit_id": str(SHARED_UNIT),
                "weight": "2.5",
            },
            {
                "user_id": str(USER_C),
                "unit_id": str(SINGLE_UNIT_C),
                "weight": "1.0",
            },
            {
                "user_id": str(USER_D),
                "unit_id": str(SINGLE_UNIT_D),
                "weight": "1.0",
            },
            {
                "user_id": str(SILENT_USER),
                "unit_id": str(SILENT_UNIT),
                "weight": "1.0",
            },
        ],
    }
    open_motion = await client.post(
        "/motions/open", json=payload, headers=bearer(service_token())
    )
    assert open_motion.status_code == status.HTTP_200_OK

    casts_coowner_a = await client.post(
        f"/motions/{motion_id}/ballots",
        json={"choice": "yes", "unit_id": str(SHARED_UNIT)},
        headers=bearer(user_token(COOWNER_A)),
    )
    assert casts_coowner_a.status_code == status.HTTP_201_CREATED

    casts_user_c = await client.post(
        f"/motions/{motion_id}/ballots",
        json={"choice": "yes", "unit_id": str(SINGLE_UNIT_C)},
        headers=bearer(user_token(USER_C)),
    )
    assert casts_user_c.status_code == status.HTTP_201_CREATED

    casts_user_d = await client.post(
        f"/motions/{motion_id}/ballots",
        json={"choice": "no", "unit_id": str(SINGLE_UNIT_D)},
        headers=bearer(user_token(USER_D)),
    )
    assert casts_user_d.status_code == status.HTTP_201_CREATED

    casts_coowner_b = await client.post(
        f"/motions/{motion_id}/ballots",
        json={"choice": "yes", "unit_id": str(SHARED_UNIT)},
        headers=bearer(user_token(COOWNER_B)),
    )
    assert casts_coowner_b.status_code == status.HTTP_200_OK

    seal = await client.post(
        f"/motions/{motion_id}/seal", headers=bearer(service_token())
    )
    assert seal.status_code == status.HTTP_200_OK, seal.text

    receipt = await client.get(
        f"/motions/{motion_id}/receipt/{SINGLE_UNIT_D}",
        headers=bearer(service_token()),
    )
    assert receipt.status_code == status.HTTP_200_OK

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

    receipt_data = cast(ReceiptResponseBody, receipt.json())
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


@pytest.mark.usefixtures("chain")
async def test_full_flow(client: AsyncClient, db_session: AsyncSession):
    motion_id = uuid.uuid4()

    payload: MotionPayload = {
        "id": f"{motion_id}",
        "quorum_basis": QuorumBasis.headcount,
        "quorum_threshold": "0.7",
        "threshold": "0.5",
        "roster": [
            {
                "user_id": str(COOWNER_A),
                "unit_id": str(SHARED_UNIT),
                "weight": "2.5",
            },
            {
                "user_id": str(COOWNER_B),
                "unit_id": str(SHARED_UNIT),
                "weight": "2.5",
            },
            {
                "user_id": str(USER_C),
                "unit_id": str(SINGLE_UNIT_C),
                "weight": "1.0",
            },
            {
                "user_id": str(USER_D),
                "unit_id": str(SINGLE_UNIT_D),
                "weight": "1.0",
            },
            {
                "user_id": str(SILENT_USER),
                "unit_id": str(SILENT_UNIT),
                "weight": "1.0",
            },
        ],
    }

    open_motion = await client.post(
        "/motions/open", json=payload, headers=bearer(service_token())
    )

    assert open_motion.status_code == status.HTTP_200_OK

    casts_coowner_a = await client.post(
        f"/motions/{motion_id}/ballots",
        json={"choice": "yes", "unit_id": str(SHARED_UNIT)},
        headers=bearer(user_token(COOWNER_A)),
    )
    assert casts_coowner_a.status_code == status.HTTP_201_CREATED

    casts_user_c = await client.post(
        f"/motions/{motion_id}/ballots",
        json={"choice": "yes", "unit_id": str(SINGLE_UNIT_C)},
        headers=bearer(user_token(USER_C)),
    )
    assert casts_user_c.status_code == status.HTTP_201_CREATED

    casts_user_d = await client.post(
        f"/motions/{motion_id}/ballots",
        json={"choice": "no", "unit_id": str(SINGLE_UNIT_D)},
        headers=bearer(user_token(USER_D)),
    )
    assert casts_user_d.status_code == status.HTTP_201_CREATED

    casts_coowner_b = await client.post(
        f"/motions/{motion_id}/ballots",
        json={"choice": "yes", "unit_id": str(SHARED_UNIT)},
        headers=bearer(user_token(COOWNER_B)),
    )
    assert casts_coowner_b.status_code == status.HTTP_200_OK

    seal = await client.post(
        f"/motions/{motion_id}/seal", headers=bearer(service_token())
    )

    assert seal.status_code == status.HTTP_200_OK, seal.text

    decision = await db_session.scalar(
        select(Decision).where(Decision.motion_id == motion_id)
    )

    assert decision is not None

    assert decision.tally_yes == Decimal("3.5000")
    assert decision.tally_no == Decimal("1.0000")
    assert decision.quorum_met is True
    assert decision.outcome == Outcome.passed

    published_roster = await client.get(
        f"/motions/{motion_id}/roster", headers=bearer(service_token())
    )

    assert published_roster.status_code == status.HTTP_200_OK

    published_roster_data = cast(RosterResponseBody, published_roster.json())

    published_units = [
        e["unit_id"]
        for e in published_roster_data["entries"]
        if e["unit_id"] == str(SHARED_UNIT)
    ]
    assert len(published_units) == 1

    tally = await client.get(
        f"/motions/{motion_id}/tally", headers=bearer(service_token())
    )

    assert tally.status_code == status.HTTP_200_OK

    tally_data = cast(TallyResponseBody, tally.json())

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
        f"/motions/{motion_id}/receipt/{SILENT_UNIT}",
        headers=bearer(service_token()),
    )

    assert no_receipt.status_code == status.HTTP_404_NOT_FOUND

    receipt = await client.get(
        f"/motions/{motion_id}/receipt/{SINGLE_UNIT_D}",
        headers=bearer(service_token()),
    )

    assert receipt.status_code == status.HTTP_200_OK

    receipt_data = cast(ReceiptResponseBody, receipt.json())

    leaf = rebuild_leaf(receipt_data)
    built = fold_path(
        leaf,
        receipt_data["leaf_index"],
        receipt_data["leaf_count"],
        [bytes.fromhex(p) for p in receipt_data["merkle_path"]],
    ).hex()

    assert built == receipt_data["signed_root"]["root"]


@pytest.mark.usefixtures("chain")
async def test_interleave_seal(
    sessionmaker_factory: async_sessionmaker[AsyncSession],
    client: AsyncClient,
    db_session: AsyncSession,
):
    motion_id = uuid.uuid4()

    payload: MotionPayload = {
        "id": f"{motion_id}",
        "quorum_basis": QuorumBasis.headcount,
        "quorum_threshold": "0.7",
        "threshold": "0.5",
        "roster": [
            {
                "user_id": str(COOWNER_A),
                "unit_id": str(SHARED_UNIT),
                "weight": "2.5",
            },
            {
                "user_id": str(COOWNER_B),
                "unit_id": str(SHARED_UNIT),
                "weight": "2.5",
            },
            {
                "user_id": str(USER_C),
                "unit_id": str(SINGLE_UNIT_C),
                "weight": "1.0",
            },
            {
                "user_id": str(USER_D),
                "unit_id": str(SINGLE_UNIT_D),
                "weight": "1.0",
            },
            {
                "user_id": str(SILENT_USER),
                "unit_id": str(SILENT_UNIT),
                "weight": "1.0",
            },
        ],
    }

    open_motion = await client.post(
        "/motions/open", json=payload, headers=bearer(service_token())
    )

    assert open_motion.status_code == status.HTTP_200_OK

    casts_coowner_a = await client.post(
        f"/motions/{motion_id}/ballots",
        json={"choice": "yes", "unit_id": str(SHARED_UNIT)},
        headers=bearer(user_token(COOWNER_A)),
    )
    assert casts_coowner_a.status_code == status.HTTP_201_CREATED

    casts_user_c = await client.post(
        f"/motions/{motion_id}/ballots",
        json={"choice": "yes", "unit_id": str(SINGLE_UNIT_C)},
        headers=bearer(user_token(USER_C)),
    )
    assert casts_user_c.status_code == status.HTTP_201_CREATED

    async with sessionmaker_factory() as s1:
        motion_s1 = await lock_motion(motion_id=motion_id, session=s1)
        motion_s1.motion_status = MotionStatus.sealing

        task = asyncio.create_task(
            client.post(
                f"/motions/{motion_s1.id}/ballots",
                json={"choice": "yes", "unit_id": str(SINGLE_UNIT_D)},
                headers=bearer(user_token(USER_D)),
            )
        )

        task_2 = asyncio.create_task(
            client.delete(
                f"/motions/{motion_s1.id}/ballots/{SINGLE_UNIT_C}",
                headers=bearer(user_token(USER_C)),
            )
        )

        # tasks wait here on the motion row's FOR UPDATE, held by s1. each first
        # takes FOR SHARE on its own roster row in get_voter_entries, which conflicts
        # with nothing here, and holds it for the whole wait. this only proves there
        # is blocking. the 409 response below proves the ballot/withdraw was
        # rejected, not just delayed.

        await asyncio.sleep(0.2)
        assert not task.done()
        assert not task_2.done()

        await s1.commit()

        resp = await task
        assert resp.status_code == status.HTTP_409_CONFLICT

        resp_2 = await task_2
        assert resp_2.status_code == status.HTTP_409_CONFLICT

        seal = await client.post(
            f"/motions/{motion_s1.id}/seal", headers=bearer(service_token())
        )

        assert seal.status_code == status.HTTP_200_OK

        no_receipt = await client.get(
            f"/motions/{motion_s1.id}/receipt/{SINGLE_UNIT_D}",
            headers=bearer(service_token()),
        )

        assert no_receipt.status_code == status.HTTP_404_NOT_FOUND

        receipt = await client.get(
            f"/motions/{motion_s1.id}/receipt/{SINGLE_UNIT_C}",
            headers=bearer(service_token()),
        )

        assert receipt.status_code == status.HTTP_200_OK
        assert receipt.json()["choice"] == "yes"

        assert len(await get_live_ballots(motion_id, db_session)) == 2


@pytest.mark.usefixtures("chain")
async def test_seal_twice(client: AsyncClient, contract: AsyncContract):
    motion_id = uuid.uuid4()
    unit_id = uuid.uuid4()
    unit_id2 = uuid.uuid4()
    payload: MotionPayload = {
        "id": f"{motion_id}",
        "quorum_basis": QuorumBasis.headcount,
        "quorum_threshold": "0.5",
        "threshold": "0.5",
        "roster": [
            {
                "user_id": f"{uuid.uuid4()}",
                "unit_id": f"{unit_id}",
                "weight": "2.5",
            },
            {
                "user_id": f"{uuid.uuid4()}",
                "unit_id": f"{unit_id2}",
                "weight": "1.0000",
            },
        ],
    }

    r = await client.post(
        "/motions/open", json=payload, headers=bearer(service_token())
    )

    assert r.status_code == status.HTTP_200_OK

    r2 = await client.post(
        f"/motions/{motion_id}/seal", headers=bearer(service_token())
    )
    assert r2.status_code == status.HTTP_200_OK

    r3 = await client.post(
        f"/motions/{motion_id}/seal", headers=bearer(service_token())
    )
    assert r3.status_code == status.HTTP_200_OK

    logs = await real_chain.committed_logs(contract, motion_id, from_block=0)
    assert r2.json() == r3.json()
    assert len(logs) == 2
    assert sorted([logs[0]["args"]["kind"], logs[1]["args"]["kind"]]) == [
        real_chain.Kind.ROSTER_ROOT,
        real_chain.Kind.SEALED_ROOT,
    ]


@pytest.mark.usefixtures("chain")
async def test_crash_between_sealing_and_anchor(
    client: AsyncClient, db_session: AsyncSession, contract: AsyncContract
):
    motion_id = uuid.uuid4()
    unit_id = uuid.uuid4()
    unit_id2 = uuid.uuid4()
    payload: MotionPayload = {
        "id": f"{motion_id}",
        "quorum_basis": QuorumBasis.headcount,
        "quorum_threshold": "0.5",
        "threshold": "0.5",
        "roster": [
            {
                "user_id": f"{uuid.uuid4()}",
                "unit_id": f"{unit_id}",
                "weight": "2.5",
            },
            {
                "user_id": f"{uuid.uuid4()}",
                "unit_id": f"{unit_id2}",
                "weight": "1.0000",
            },
        ],
    }

    r = await client.post(
        "/motions/open", json=payload, headers=bearer(service_token())
    )

    assert r.status_code == status.HTTP_200_OK

    _ = await db_session.execute(
        update(Motion)
        .where(Motion.id == motion_id)
        .values(motion_status=MotionStatus.sealing)
    )
    await db_session.commit()

    r2 = await client.post(
        f"/motions/{motion_id}/seal", headers=bearer(service_token())
    )
    assert r2.status_code == status.HTTP_200_OK

    logs = await real_chain.committed_logs(contract, motion_id, from_block=0)
    assert len(logs) == 2
    assert sorted([logs[0]["args"]["kind"], logs[1]["args"]["kind"]]) == [
        real_chain.Kind.ROSTER_ROOT,
        real_chain.Kind.SEALED_ROOT,
    ]

    r3 = await client.get(
        f"/motions/{motion_id}/tally", headers=bearer(service_token())
    )

    assert r3.status_code == status.HTTP_200_OK
    assert r3.json()["motion_id"] == str(motion_id)
    assert r3.json()["outcome"] == Outcome.no_quorum
    assert r2.json()["tx_hash"] == r3.json()["anchored_tx"]


@pytest.mark.usefixtures("chain")
async def test_anchor_succeeds_but_receipt_is_lost(
    client: AsyncClient, monkeypatch: pytest.MonkeyPatch, contract: AsyncContract
):
    real_commit: real_chain.Commit = real_chain.commit

    @commit_stub
    async def anchor_then_die(
        w3: AsyncWeb3[AsyncHTTPProvider],
        contract: AsyncContract,
        motion_id: uuid.UUID,
        kind: real_chain.Kind,
        root: bytes,
        key: str,
        chain_id: int,
        *,
        nonce_lock: asyncio.Lock,
    ):
        _ = await real_commit(
            w3, contract, motion_id, kind, root, key, chain_id, nonce_lock=nonce_lock
        )
        raise RuntimeError("receipt lost")

    motion_id = uuid.uuid4()
    unit_id = uuid.uuid4()
    unit_id2 = uuid.uuid4()
    payload: MotionPayload = {
        "id": f"{motion_id}",
        "quorum_basis": QuorumBasis.headcount,
        "quorum_threshold": "0.5",
        "threshold": "0.5",
        "roster": [
            {
                "user_id": f"{uuid.uuid4()}",
                "unit_id": f"{unit_id}",
                "weight": "2.5",
            },
            {
                "user_id": f"{uuid.uuid4()}",
                "unit_id": f"{unit_id2}",
                "weight": "1.0000",
            },
        ],
    }

    r = await client.post(
        "/motions/open", json=payload, headers=bearer(service_token())
    )

    assert r.status_code == status.HTTP_200_OK

    monkeypatch.setattr(real_chain, "commit", anchor_then_die)

    r2 = await client.post(
        f"/motions/{motion_id}/seal", headers=bearer(service_token())
    )
    assert r2.status_code == status.HTTP_200_OK

    logs = await real_chain.committed_logs(contract, motion_id, from_block=0)
    assert len(logs) == 2
    assert sorted([logs[0]["args"]["kind"], logs[1]["args"]["kind"]]) == [
        real_chain.Kind.ROSTER_ROOT,
        real_chain.Kind.SEALED_ROOT,
    ]

    sealed_log = next(
        log for log in logs if log["args"]["kind"] == real_chain.Kind.SEALED_ROOT
    )
    assert r2.json()["tx_hash"] == sealed_log["transactionHash"].hex()


@pytest.mark.usefixtures("chain")
async def test_broadcast_fails_then_retry_succeeds(
    client: AsyncClient,
    monkeypatch: pytest.MonkeyPatch,
    db_session: AsyncSession,
    contract: AsyncContract,
):
    real_commit: real_chain.Commit = real_chain.commit

    @commit_stub
    async def die_before_broadcast(*args: object, **kwargs: object) -> NoReturn:
        _ = args
        _ = kwargs
        raise RuntimeError("broadcast fails")

    motion_id = uuid.uuid4()
    unit_id = uuid.uuid4()
    unit_id2 = uuid.uuid4()
    payload: MotionPayload = {
        "id": f"{motion_id}",
        "quorum_basis": QuorumBasis.headcount,
        "quorum_threshold": "0.5",
        "threshold": "0.5",
        "roster": [
            {
                "user_id": f"{uuid.uuid4()}",
                "unit_id": f"{unit_id}",
                "weight": "2.5",
            },
            {
                "user_id": f"{uuid.uuid4()}",
                "unit_id": f"{unit_id2}",
                "weight": "1.0000",
            },
        ],
    }

    r = await client.post(
        "/motions/open", json=payload, headers=bearer(service_token())
    )

    assert r.status_code == status.HTTP_200_OK

    monkeypatch.setattr(real_chain, "commit", die_before_broadcast)

    r2 = await client.post(
        f"/motions/{motion_id}/seal", headers=bearer(service_token())
    )
    assert r2.status_code == status.HTTP_503_SERVICE_UNAVAILABLE
    assert r2.json()["detail"] == "anchoring did not complete, motion is in 'sealing'"

    motion = await db_session.get(Motion, motion_id, populate_existing=True)
    assert motion is not None
    assert motion.motion_status == MotionStatus.sealing

    logs = await real_chain.committed_logs(contract, motion_id, from_block=0)
    assert len(logs) == 1
    assert logs[0]["args"]["kind"] == real_chain.Kind.ROSTER_ROOT

    monkeypatch.setattr(real_chain, "commit", real_commit)

    r3 = await client.post(
        f"/motions/{motion_id}/seal", headers=bearer(service_token())
    )
    assert r3.status_code == status.HTTP_200_OK

    logs = await real_chain.committed_logs(contract, motion_id, from_block=0)
    assert len(logs) == 2
    assert sorted([logs[0]["args"]["kind"], logs[1]["args"]["kind"]]) == [
        real_chain.Kind.ROSTER_ROOT,
        real_chain.Kind.SEALED_ROOT,
    ]

    sealed_log = next(
        log for log in logs if log["args"]["kind"] == real_chain.Kind.SEALED_ROOT
    )
    assert r3.json()["tx_hash"] == sealed_log["transactionHash"].hex()


@pytest.mark.usefixtures("chain")
async def test_proof_row_conflict(
    client: AsyncClient,
    monkeypatch: pytest.MonkeyPatch,
    db_session: AsyncSession,
    contract: AsyncContract,
):
    real_commit: real_chain.Commit = real_chain.commit

    @commit_stub
    async def anchor_then_lose_the_race(
        w3: AsyncWeb3[AsyncHTTPProvider],
        contract: AsyncContract,
        motion_id: uuid.UUID,
        kind: real_chain.Kind,
        root: bytes,
        key: str,
        chain_id: int,
        *,
        nonce_lock: asyncio.Lock,
    ) -> TxReceipt:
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
        _ = await db_session.execute(
            update(Motion)
            .where(Motion.id == motion_id)
            .values(motion_status=MotionStatus.sealed)
        )
        await db_session.commit()
        return receipt

    motion_id = uuid.uuid4()
    unit_id = uuid.uuid4()
    unit_id2 = uuid.uuid4()
    payload: MotionPayload = {
        "id": f"{motion_id}",
        "quorum_basis": QuorumBasis.headcount,
        "quorum_threshold": "0.5",
        "threshold": "0.5",
        "roster": [
            {
                "user_id": f"{uuid.uuid4()}",
                "unit_id": f"{unit_id}",
                "weight": "2.5",
            },
            {
                "user_id": f"{uuid.uuid4()}",
                "unit_id": f"{unit_id2}",
                "weight": "1.0000",
            },
        ],
    }

    r = await client.post(
        "/motions/open", json=payload, headers=bearer(service_token())
    )

    assert r.status_code == status.HTTP_200_OK

    monkeypatch.setattr(real_chain, "commit", anchor_then_lose_the_race)

    r2 = await client.post(
        f"/motions/{motion_id}/seal", headers=bearer(service_token())
    )
    assert r2.status_code == status.HTTP_200_OK

    logs = await real_chain.committed_logs(contract, motion_id, from_block=0)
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


@pytest.mark.usefixtures("chain")
async def test_concurrent_seals_anchor_once(
    client: AsyncClient, db_session: AsyncSession, contract: AsyncContract
):
    motion_id = uuid.uuid4()
    unit_id = uuid.uuid4()
    unit_id2 = uuid.uuid4()
    payload: MotionPayload = {
        "id": f"{motion_id}",
        "quorum_basis": QuorumBasis.headcount,
        "quorum_threshold": "0.5",
        "threshold": "0.5",
        "roster": [
            {
                "user_id": f"{uuid.uuid4()}",
                "unit_id": f"{unit_id}",
                "weight": "2.5",
            },
            {
                "user_id": f"{uuid.uuid4()}",
                "unit_id": f"{unit_id2}",
                "weight": "1.0000",
            },
        ],
    }

    r1 = await client.post(
        "/motions/open", json=payload, headers=bearer(service_token())
    )
    assert r1.status_code == status.HTTP_200_OK

    r2, r3 = await asyncio.gather(
        client.post(f"/motions/{motion_id}/seal", headers=bearer(service_token())),
        client.post(f"/motions/{motion_id}/seal", headers=bearer(service_token())),
    )

    assert r2.status_code == r3.status_code == status.HTTP_200_OK
    assert r2.json() == r3.json()

    logs = await real_chain.committed_logs(contract, motion_id, from_block=0)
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


async def _cast(
    *,
    client: AsyncClient,
    motion_id: uuid.UUID,
    user_id: uuid.UUID,
    choice: CastChoice,
    unit_id: uuid.UUID,
) -> httpx.Response:
    return await client.post(
        f"/motions/{motion_id}/ballots",
        json={"choice": str(choice), "unit_id": str(unit_id)},
        headers=bearer(user_token(user_id)),
    )


async def _open(
    *,
    client: AsyncClient,
    motion_id: uuid.UUID,
    quorum_basis: QuorumBasis = QuorumBasis.headcount,
    quorum_threshold: Decimal = DEFAULT_QUORUM_THRESHOLD,
    threshold: Decimal = DEFAULT_THRESHOLD,
    roster: list[RosterEntryPayload],
) -> httpx.Response:
    payload: MotionPayload = {
        "id": str(motion_id),
        "quorum_basis": quorum_basis,
        "quorum_threshold": str(quorum_threshold),
        "threshold": str(threshold),
        "roster": roster,
    }
    return await client.post(
        "/motions/open",
        json=payload,
        headers=bearer(service_token()),
    )


@pytest.mark.usefixtures("chain")
async def test_seal_refuses_a_roster_edited_after_open(
    client: AsyncClient,
    contract: AsyncContract,
    sessionmaker_factory: async_sessionmaker[AsyncSession],
):
    motion = uuid.uuid4()

    roster: list[RosterEntryPayload] = [
        {
            "user_id": str(COOWNER_A),
            "unit_id": str(SHARED_UNIT),
            "weight": "2.5",
        },
        {
            "user_id": str(COOWNER_B),
            "unit_id": str(SHARED_UNIT),
            "weight": "2.5",
        },
        {
            "user_id": str(USER_C),
            "unit_id": str(SINGLE_UNIT_C),
            "weight": "1.0",
        },
        {
            "user_id": str(USER_D),
            "unit_id": str(SINGLE_UNIT_D),
            "weight": "1.0",
        },
        {
            "user_id": str(SILENT_USER),
            "unit_id": str(SILENT_UNIT),
            "weight": "1.0",
        },
    ]

    open_motion = await _open(client=client, motion_id=motion, roster=roster)
    assert open_motion.status_code == status.HTTP_200_OK

    cast_coowner_a_vote = await _cast(
        client=client,
        motion_id=motion,
        user_id=COOWNER_A,
        choice=CastChoice.yes,
        unit_id=SHARED_UNIT,
    )
    assert cast_coowner_a_vote.status_code == status.HTTP_201_CREATED

    cast_user_c_vote = await _cast(
        client=client,
        motion_id=motion,
        user_id=USER_C,
        choice=CastChoice.yes,
        unit_id=SINGLE_UNIT_C,
    )
    assert cast_user_c_vote.status_code == status.HTTP_201_CREATED

    cast_user_d_vote = await _cast(
        client=client,
        motion_id=motion,
        user_id=USER_D,
        choice=CastChoice.no,
        unit_id=SINGLE_UNIT_D,
    )
    assert cast_user_d_vote.status_code == status.HTTP_201_CREATED

    async with sessionmaker_factory() as editor:
        _ = await editor.execute(
            update(RosterEntry)
            .where(
                RosterEntry.motion_id == motion, RosterEntry.unit_id == SINGLE_UNIT_C
            )
            .values(weight=Decimal("2.000"))
        )
        await editor.commit()

    seal = await client.post(f"/motions/{motion}/seal", headers=bearer(service_token()))
    assert seal.status_code == status.HTTP_409_CONFLICT
    assert seal.json()["detail"] == "roster_diverged_from_anchor"

    async with sessionmaker_factory() as checker:
        m = await checker.scalar(select(Motion).where(Motion.id == motion))
        assert m is not None
        assert m.motion_status == MotionStatus.open

        d = await checker.scalar(select(Decision).where(Decision.motion_id == motion))
        assert d is None

        logs = await real_chain.committed_logs(contract, motion, from_block=0)
        assert len(logs) == 1
        assert logs[0]["args"]["kind"] == real_chain.Kind.ROSTER_ROOT


@pytest.mark.usefixtures("chain")
async def test_seal_refuses_disagreeing_co_owner_weights(
    client: AsyncClient, sessionmaker_factory: async_sessionmaker[AsyncSession]
):
    motion = uuid.uuid4()

    roster: list[RosterEntryPayload] = [
        {
            "user_id": str(COOWNER_A),
            "unit_id": str(SHARED_UNIT),
            "weight": "2.5",
        },
        {
            "user_id": str(COOWNER_B),
            "unit_id": str(SHARED_UNIT),
            "weight": "2.5",
        },
        {
            "user_id": str(USER_C),
            "unit_id": str(SINGLE_UNIT_C),
            "weight": "1.0",
        },
        {
            "user_id": str(USER_D),
            "unit_id": str(SINGLE_UNIT_D),
            "weight": "1.0",
        },
        {
            "user_id": str(SILENT_USER),
            "unit_id": str(SILENT_UNIT),
            "weight": "1.0",
        },
    ]

    open_motion = await _open(client=client, motion_id=motion, roster=roster)
    assert open_motion.status_code == status.HTTP_200_OK

    cast_coowner_a_vote = await _cast(
        client=client,
        motion_id=motion,
        user_id=COOWNER_A,
        choice=CastChoice.yes,
        unit_id=SHARED_UNIT,
    )
    assert cast_coowner_a_vote.status_code == status.HTTP_201_CREATED

    cast_user_c_vote = await _cast(
        client=client,
        motion_id=motion,
        user_id=USER_C,
        choice=CastChoice.yes,
        unit_id=SINGLE_UNIT_C,
    )
    assert cast_user_c_vote.status_code == status.HTTP_201_CREATED

    cast_user_d_vote = await _cast(
        client=client,
        motion_id=motion,
        user_id=USER_D,
        choice=CastChoice.no,
        unit_id=SINGLE_UNIT_D,
    )
    assert cast_user_d_vote.status_code == status.HTTP_201_CREATED

    async with sessionmaker_factory() as editor:
        _ = await editor.execute(
            update(RosterEntry)
            .where(RosterEntry.motion_id == motion, RosterEntry.user_id == COOWNER_B)
            .values(weight=Decimal("2.000"))
        )
        await editor.commit()

    seal = await client.post(f"/motions/{motion}/seal", headers=bearer(service_token()))
    assert seal.status_code == status.HTTP_409_CONFLICT
    assert seal.json()["detail"] == "roster_weights_disagree"

    async with sessionmaker_factory() as checker:
        m = await checker.scalar(select(Motion).where(Motion.id == motion))
        assert m is not None
        assert m.motion_status == MotionStatus.open

        d = await checker.scalar(select(Decision).where(Decision.motion_id == motion))
        assert d is None


@pytest.mark.usefixtures("chain")
async def test_seal_unchanged_for_a_roster_matching_its_anchor(
    client: AsyncClient, sessionmaker_factory: async_sessionmaker[AsyncSession]
):
    motion = uuid.uuid4()

    roster: list[RosterEntryPayload] = [
        {
            "user_id": str(COOWNER_A),
            "unit_id": str(SHARED_UNIT),
            "weight": "2.5",
        },
        {
            "user_id": str(COOWNER_B),
            "unit_id": str(SHARED_UNIT),
            "weight": "2.5",
        },
        {
            "user_id": str(USER_C),
            "unit_id": str(SINGLE_UNIT_C),
            "weight": "1.0",
        },
        {
            "user_id": str(USER_D),
            "unit_id": str(SINGLE_UNIT_D),
            "weight": "1.0",
        },
        {
            "user_id": str(SILENT_USER),
            "unit_id": str(SILENT_UNIT),
            "weight": "1.0",
        },
    ]

    open_motion = await _open(client=client, motion_id=motion, roster=roster)
    assert open_motion.status_code == status.HTTP_200_OK

    cast_coowner_a_vote = await _cast(
        client=client,
        motion_id=motion,
        user_id=COOWNER_A,
        choice=CastChoice.yes,
        unit_id=SHARED_UNIT,
    )
    assert cast_coowner_a_vote.status_code == status.HTTP_201_CREATED

    cast_user_c_vote = await _cast(
        client=client,
        motion_id=motion,
        user_id=USER_C,
        choice=CastChoice.yes,
        unit_id=SINGLE_UNIT_C,
    )
    assert cast_user_c_vote.status_code == status.HTTP_201_CREATED

    cast_user_d_vote = await _cast(
        client=client,
        motion_id=motion,
        user_id=USER_D,
        choice=CastChoice.no,
        unit_id=SINGLE_UNIT_D,
    )
    assert cast_user_d_vote.status_code == status.HTTP_201_CREATED

    seal = await client.post(f"/motions/{motion}/seal", headers=bearer(service_token()))
    assert seal.status_code == status.HTTP_200_OK

    collapsed_units = {
        SHARED_UNIT: Decimal("2.5000"),
        SINGLE_UNIT_C: Decimal("1.0000"),
        SINGLE_UNIT_D: Decimal("1.0000"),
        SILENT_UNIT: Decimal("1.0000"),
    }

    roster_leaves = [
        rebuild_roster_leaf(str(motion), str(unit), str(weight))
        for unit, weight in collapsed_units.items()
    ]

    root = merkle_root(roster_leaves)

    async with sessionmaker_factory() as checker:
        roster_commitment_root = await checker.scalar(
            select(RosterCommitment.merkle_root).where(
                RosterCommitment.motion_id == motion
            )
        )
        assert roster_commitment_root == root.hex()

        d = await checker.scalar(select(Decision).where(Decision.motion_id == motion))
        assert d is not None
        assert d.outcome == Outcome.passed
        assert d.quorum_met
        assert d.tally_no == Decimal("1.0000")
        assert d.tally_yes == Decimal("3.5000")


@pytest.mark.usefixtures("chain")
async def test_seal_refuses_a_motion_with_no_commitment(
    client: AsyncClient,
    sessionmaker_factory: async_sessionmaker[AsyncSession],
    make_motion: MakeMotion,
    contract: AsyncContract,
):
    motion = await make_motion()

    seal = await client.post(
        f"/motions/{motion.id}/seal", headers=bearer(service_token())
    )
    assert seal.status_code == status.HTTP_409_CONFLICT
    assert seal.json()["detail"] == "no_roster_commitment"

    async with sessionmaker_factory() as checker:
        d = await checker.scalar(
            select(Decision).where(Decision.motion_id == motion.id)
        )
        assert d is None

    logs = await real_chain.committed_logs(
        contract, motion.id, kind=real_chain.Kind.SEALED_ROOT, from_block=0
    )
    assert len(logs) == 0


@pytest.mark.usefixtures("chain")
async def test_seal_refuses_disagreeing_stored_anchor(
    client: AsyncClient,
    sessionmaker_factory: async_sessionmaker[AsyncSession],
):
    motion = uuid.uuid4()

    roster: list[RosterEntryPayload] = [
        {
            "user_id": str(COOWNER_A),
            "unit_id": str(SHARED_UNIT),
            "weight": "2.5",
        },
        {
            "user_id": str(COOWNER_B),
            "unit_id": str(SHARED_UNIT),
            "weight": "2.5",
        },
        {
            "user_id": str(USER_C),
            "unit_id": str(SINGLE_UNIT_C),
            "weight": "1.0",
        },
        {
            "user_id": str(USER_D),
            "unit_id": str(SINGLE_UNIT_D),
            "weight": "1.0",
        },
        {
            "user_id": str(SILENT_USER),
            "unit_id": str(SILENT_UNIT),
            "weight": "1.0",
        },
    ]

    open_motion = await _open(client=client, motion_id=motion, roster=roster)
    assert open_motion.status_code == status.HTTP_200_OK

    async with sessionmaker_factory() as editor:
        _ = await editor.execute(
            update(RosterCommitment)
            .where(RosterCommitment.motion_id == motion)
            .values(merkle_root=secrets.token_hex(32))
        )
        await editor.commit()

    seal = await client.post(f"/motions/{motion}/seal", headers=bearer(service_token()))
    assert seal.status_code == status.HTTP_500_INTERNAL_SERVER_ERROR
    assert seal.json()["detail"] == "stored_anchor_disagrees"

    async with sessionmaker_factory() as checker:
        m = await checker.scalar(select(Motion).where(Motion.id == motion))
        assert m is not None
        assert m.motion_status == MotionStatus.open

        d = await checker.scalar(select(Decision).where(Decision.motion_id == motion))
        assert d is None


@pytest.mark.usefixtures("chain")
async def test_seal_refuses_tampered_roster(
    client: AsyncClient, sessionmaker_factory: async_sessionmaker[AsyncSession]
):
    motion = uuid.uuid4()

    roster: list[RosterEntryPayload] = [
        {
            "user_id": str(COOWNER_A),
            "unit_id": str(SHARED_UNIT),
            "weight": "2.5",
        },
        {
            "user_id": str(COOWNER_B),
            "unit_id": str(SHARED_UNIT),
            "weight": "2.5",
        },
        {
            "user_id": str(USER_C),
            "unit_id": str(SINGLE_UNIT_C),
            "weight": "1.0",
        },
        {
            "user_id": str(USER_D),
            "unit_id": str(SINGLE_UNIT_D),
            "weight": "1.0",
        },
        {
            "user_id": str(SILENT_USER),
            "unit_id": str(SILENT_UNIT),
            "weight": "1.0",
        },
    ]

    open_motion = await _open(client=client, motion_id=motion, roster=roster)
    assert open_motion.status_code == status.HTTP_200_OK

    entries = await client.get(
        f"/motions/{motion}/roster", headers=bearer(service_token())
    )
    assert entries.status_code == status.HTTP_200_OK

    leaves = [
        rebuild_roster_leaf(
            str(motion),
            e["unit_id"],
            "2.0000" if e["unit_id"] == str(SINGLE_UNIT_C) else e["weight"],
        )
        for e in cast(RosterResponseBody, entries.json())["entries"]
    ]

    async with sessionmaker_factory() as checker:
        commitment = await checker.scalar(
            select(RosterCommitment).where(RosterCommitment.motion_id == motion)
        )
        assert commitment is not None
        assert merkle_root(leaves) != bytes.fromhex(commitment.merkle_root)

    async with sessionmaker_factory() as editor:
        _ = await editor.execute(
            update(RosterEntry)
            .where(
                RosterEntry.motion_id == motion, RosterEntry.unit_id == SINGLE_UNIT_C
            )
            .values(weight=Decimal("2.0000"))
        )
        _ = await editor.execute(
            update(RosterCommitment)
            .where(RosterCommitment.motion_id == motion)
            .values(merkle_root=merkle_root(leaves).hex())
        )
        await editor.commit()

    seal = await client.post(f"/motions/{motion}/seal", headers=bearer(service_token()))
    assert seal.status_code == status.HTTP_500_INTERNAL_SERVER_ERROR
    assert seal.json()["detail"] == "stored_anchor_disagrees"

    async with sessionmaker_factory() as checker:
        m = await checker.scalar(select(Motion).where(Motion.id == motion))
        assert m is not None
        assert m.motion_status == MotionStatus.open

        d = await checker.scalar(select(Decision).where(Decision.motion_id == motion))
        assert d is None


@pytest.mark.usefixtures("chain")
async def test_seal_refuses_missing_commitment_row(
    client: AsyncClient, sessionmaker_factory: async_sessionmaker[AsyncSession]
):
    motion = uuid.uuid4()

    roster: list[RosterEntryPayload] = [
        {
            "user_id": str(COOWNER_A),
            "unit_id": str(SHARED_UNIT),
            "weight": "2.5",
        },
        {
            "user_id": str(COOWNER_B),
            "unit_id": str(SHARED_UNIT),
            "weight": "2.5",
        },
        {
            "user_id": str(USER_C),
            "unit_id": str(SINGLE_UNIT_C),
            "weight": "1.0",
        },
        {
            "user_id": str(USER_D),
            "unit_id": str(SINGLE_UNIT_D),
            "weight": "1.0",
        },
        {
            "user_id": str(SILENT_USER),
            "unit_id": str(SILENT_UNIT),
            "weight": "1.0",
        },
    ]

    open_motion = await _open(client=client, motion_id=motion, roster=roster)
    assert open_motion.status_code == status.HTTP_200_OK

    async with sessionmaker_factory() as editor:
        _ = await editor.execute(
            delete(RosterCommitment).where(RosterCommitment.motion_id == motion)
        )
        await editor.commit()

    seal = await client.post(f"/motions/{motion}/seal", headers=bearer(service_token()))
    assert seal.status_code == status.HTTP_500_INTERNAL_SERVER_ERROR
    assert seal.json()["detail"] == "no_roster_row"

    async with sessionmaker_factory() as checker:
        m = await checker.scalar(select(Motion).where(Motion.id == motion))
        assert m is not None
        assert m.motion_status == MotionStatus.open

        d = await checker.scalar(select(Decision).where(Decision.motion_id == motion))
        assert d is None


@pytest.mark.usefixtures("chain")
async def test_seal_refuses_motion_mid_open_broadcast(
    client: AsyncClient, sessionmaker_factory: async_sessionmaker[AsyncSession]
):
    motion = uuid.uuid4()

    roster: list[RosterEntryPayload] = [
        {
            "user_id": str(COOWNER_A),
            "unit_id": str(SHARED_UNIT),
            "weight": "2.5",
        },
        {
            "user_id": str(COOWNER_B),
            "unit_id": str(SHARED_UNIT),
            "weight": "2.5",
        },
        {
            "user_id": str(USER_C),
            "unit_id": str(SINGLE_UNIT_C),
            "weight": "1.0",
        },
        {
            "user_id": str(USER_D),
            "unit_id": str(SINGLE_UNIT_D),
            "weight": "1.0",
        },
        {
            "user_id": str(SILENT_USER),
            "unit_id": str(SILENT_UNIT),
            "weight": "1.0",
        },
    ]

    open_motion = await _open(client=client, motion_id=motion, roster=roster)
    assert open_motion.status_code == status.HTTP_200_OK

    async with sessionmaker_factory() as editor:
        _ = await editor.execute(
            delete(RosterCommitment).where(RosterCommitment.motion_id == motion)
        )
        _ = await editor.execute(
            update(Motion)
            .where(Motion.id == motion)
            .values(motion_status=MotionStatus.anchoring)
        )
        _ = await editor.commit()

    seal = await client.post(f"/motions/{motion}/seal", headers=bearer(service_token()))
    assert seal.status_code == status.HTTP_409_CONFLICT
    assert seal.json()["detail"] == "motion is not open"

    async with sessionmaker_factory() as checker:
        d = await checker.scalar(select(Decision).where(Decision.motion_id == motion))
        assert d is None


@pytest.mark.usefixtures("chain")
async def test_seal_refuses_missing_anchor_on_chain(
    client: AsyncClient,
    sessionmaker_factory: async_sessionmaker[AsyncSession],
    make_motion: MakeMotion,
):
    motion = await make_motion()

    async with sessionmaker_factory() as editor:
        _ = await editor.execute(
            insert(RosterCommitment).values(
                id=uuid.uuid4(),
                motion_id=motion.id,
                merkle_root=secrets.token_hex(32),
                signature=secrets.token_hex(32),
                anchored_tx=secrets.token_hex(32),
            )
        )
        await editor.commit()

    seal = await client.post(
        f"/motions/{motion.id}/seal", headers=bearer(service_token())
    )
    assert seal.status_code == status.HTTP_409_CONFLICT
    assert seal.json()["detail"] == "no_roster_commitment"

    async with sessionmaker_factory() as checker:
        m = await checker.scalar(select(Motion).where(Motion.id == motion.id))
        assert m is not None
        assert m.motion_status == MotionStatus.open

        d = await checker.scalar(
            select(Decision).where(Decision.motion_id == motion.id)
        )
        assert d is None


@pytest.mark.usefixtures("chain")
async def test_seal_refuses_unreachable_node(
    client: AsyncClient,
    sessionmaker_factory: async_sessionmaker[AsyncSession],
    monkeypatch: pytest.MonkeyPatch,
):
    motion = uuid.uuid4()

    roster: list[RosterEntryPayload] = [
        {
            "user_id": str(COOWNER_A),
            "unit_id": str(SHARED_UNIT),
            "weight": "2.5",
        },
        {
            "user_id": str(COOWNER_B),
            "unit_id": str(SHARED_UNIT),
            "weight": "2.5",
        },
        {
            "user_id": str(USER_C),
            "unit_id": str(SINGLE_UNIT_C),
            "weight": "1.0",
        },
        {
            "user_id": str(USER_D),
            "unit_id": str(SINGLE_UNIT_D),
            "weight": "1.0",
        },
        {
            "user_id": str(SILENT_USER),
            "unit_id": str(SILENT_UNIT),
            "weight": "1.0",
        },
    ]

    open_motion = await _open(client=client, motion_id=motion, roster=roster)
    assert open_motion.status_code == status.HTTP_200_OK

    async def unavailable_chain(*args: object, **kwargs: object) -> NoReturn:
        _ = args
        _ = kwargs
        raise real_chain.ChainUnavailableError("roster anchor unreadable")

    monkeypatch.setattr(real_chain, "read_roster_anchor", unavailable_chain)

    seal = await client.post(f"/motions/{motion}/seal", headers=bearer(service_token()))
    assert seal.status_code == status.HTTP_503_SERVICE_UNAVAILABLE
    assert seal.json()["detail"] == "chain_unavailable"

    async with sessionmaker_factory() as checker:
        m = await checker.scalar(select(Motion).where(Motion.id == motion))
        assert m is not None
        assert m.motion_status == MotionStatus.open

        d = await checker.scalar(select(Decision).where(Decision.motion_id == motion))
        assert d is None


async def test_seal_refuses_provider_error(
    client: AsyncClient,
    chain: AsyncWeb3[AsyncHTTPProvider],
    contract: AsyncContract,
    sessionmaker_factory: async_sessionmaker[AsyncSession],
    monkeypatch: pytest.MonkeyPatch,
):
    motion = uuid.uuid4()

    roster: list[RosterEntryPayload] = [
        {
            "user_id": str(COOWNER_A),
            "unit_id": str(SHARED_UNIT),
            "weight": "2.5",
        },
        {
            "user_id": str(COOWNER_B),
            "unit_id": str(SHARED_UNIT),
            "weight": "2.5",
        },
        {
            "user_id": str(USER_C),
            "unit_id": str(SINGLE_UNIT_C),
            "weight": "1.0",
        },
        {
            "user_id": str(USER_D),
            "unit_id": str(SINGLE_UNIT_D),
            "weight": "1.0",
        },
        {
            "user_id": str(SILENT_USER),
            "unit_id": str(SILENT_UNIT),
            "weight": "1.0",
        },
    ]

    open_motion = await _open(client=client, motion_id=motion, roster=roster)
    assert open_motion.status_code == status.HTTP_200_OK

    no_code_address = chain.eth.contract(
        address=to_checksum_address("0x70997970C51812dc3A010C7d01b50e0d17dc79C8"),
        abi=contract.abi,
    )
    monkeypatch.setitem(app.dependency_overrides, get_contract, lambda: no_code_address)

    with pytest.raises(
        BadFunctionCallOutput,
        match="is contract deployed",
    ):
        _ = await client.post(
            f"/motions/{motion}/seal", headers=bearer(service_token())
        )

    async with sessionmaker_factory() as checker:
        m = await checker.scalar(select(Motion).where(Motion.id == motion))
        assert m is not None
        assert m.motion_status == MotionStatus.open

        d = await checker.scalar(select(Decision).where(Decision.motion_id == motion))
        assert d is None


async def test_seal_anchor_read_does_not_hold_motion_lock(
    client: AsyncClient,
    contract: AsyncContract,
    monkeypatch: pytest.MonkeyPatch,
    sessionmaker_factory: async_sessionmaker[AsyncSession],
):
    motion = uuid.uuid4()

    roster: list[RosterEntryPayload] = [
        {
            "user_id": str(COOWNER_A),
            "unit_id": str(SHARED_UNIT),
            "weight": "2.5",
        },
        {
            "user_id": str(COOWNER_B),
            "unit_id": str(SHARED_UNIT),
            "weight": "2.5",
        },
        {
            "user_id": str(USER_C),
            "unit_id": str(SINGLE_UNIT_C),
            "weight": "1.0",
        },
        {
            "user_id": str(USER_D),
            "unit_id": str(SINGLE_UNIT_D),
            "weight": "1.0",
        },
        {
            "user_id": str(SILENT_USER),
            "unit_id": str(SILENT_UNIT),
            "weight": "1.0",
        },
    ]

    open_motion = await _open(client=client, motion_id=motion, roster=roster)
    assert open_motion.status_code == status.HTTP_200_OK

    started = asyncio.Event()
    release = asyncio.Event()

    on_chain_roster_anchor = await real_chain.read_roster_anchor(contract, motion)

    async def slow_read_roster_anchor(*args: object, **kwargs: object):
        _ = args
        _ = kwargs
        started.set()
        _ = await release.wait()
        return on_chain_roster_anchor

    monkeypatch.setattr(real_chain, "read_roster_anchor", slow_read_roster_anchor)

    seal_task = asyncio.create_task(
        client.post(f"/motions/{motion}/seal", headers=bearer(service_token()))
    )
    _ = await asyncio.wait_for(started.wait(), 0.2)

    try:
        async with sessionmaker_factory() as checker:
            m = await asyncio.wait_for(
                lock_motion(motion_id=motion, session=checker), 0.2
            )
            assert m.motion_status == MotionStatus.open
            await checker.commit()

        release.set()
        r = await seal_task
        assert r.status_code == 200
    finally:
        release.set()
        with contextlib.suppress(Exception):
            await seal_task


@pytest.mark.usefixtures("chain")
async def test_seal_returns_503_when_anchor_read_exceeds_timeout(
    client: AsyncClient,
    sessionmaker_factory: async_sessionmaker[AsyncSession],
    monkeypatch: pytest.MonkeyPatch,
):
    motion = uuid.uuid4()

    roster: list[RosterEntryPayload] = [
        {
            "user_id": str(COOWNER_A),
            "unit_id": str(SHARED_UNIT),
            "weight": "2.5",
        },
        {
            "user_id": str(COOWNER_B),
            "unit_id": str(SHARED_UNIT),
            "weight": "2.5",
        },
        {
            "user_id": str(USER_C),
            "unit_id": str(SINGLE_UNIT_C),
            "weight": "1.0",
        },
        {
            "user_id": str(USER_D),
            "unit_id": str(SINGLE_UNIT_D),
            "weight": "1.0",
        },
        {
            "user_id": str(SILENT_USER),
            "unit_id": str(SILENT_UNIT),
            "weight": "1.0",
        },
    ]

    open_motion = await _open(client=client, motion_id=motion, roster=roster)
    assert open_motion.status_code == status.HTTP_200_OK

    async def hanging_read_roster_anchor(*args: object, **kwargs: object):
        _ = args
        _ = kwargs
        _ = await asyncio.sleep(ANCHOR_READ_TIMEOUT_SECONDS + 2)

    monkeypatch.setattr(real_chain, "read_roster_anchor", hanging_read_roster_anchor)

    start = time.monotonic()
    r = await client.post(f"/motions/{motion}/seal", headers=bearer(service_token()))
    elapsed = time.monotonic() - start

    assert r.status_code == status.HTTP_503_SERVICE_UNAVAILABLE
    assert elapsed < ANCHOR_READ_TIMEOUT_SECONDS + 1

    async with sessionmaker_factory() as checker:
        m = await checker.scalar(select(Motion).where(Motion.id == motion))
        assert m is not None and m.motion_status == MotionStatus.open
        d = await checker.scalar(select(Decision).where(Decision.motion_id == motion))
        assert d is None


@pytest.mark.usefixtures("chain")
async def test_seal_replay_answers_503_when_chain_unreachable(
    client: AsyncClient,
    monkeypatch: pytest.MonkeyPatch,
):
    motion = uuid.uuid4()

    roster: list[RosterEntryPayload] = [
        {
            "user_id": str(COOWNER_A),
            "unit_id": str(SHARED_UNIT),
            "weight": "2.5",
        },
        {
            "user_id": str(COOWNER_B),
            "unit_id": str(SHARED_UNIT),
            "weight": "2.5",
        },
        {
            "user_id": str(USER_C),
            "unit_id": str(SINGLE_UNIT_C),
            "weight": "1.0",
        },
        {
            "user_id": str(USER_D),
            "unit_id": str(SINGLE_UNIT_D),
            "weight": "1.0",
        },
        {
            "user_id": str(SILENT_USER),
            "unit_id": str(SILENT_UNIT),
            "weight": "1.0",
        },
    ]

    open_motion = await _open(client=client, motion_id=motion, roster=roster)
    assert open_motion.status_code == status.HTTP_200_OK

    seal = await client.post(f"/motions/{motion}/seal", headers=bearer(service_token()))
    assert seal.status_code == status.HTTP_200_OK

    async def unavailable_chain(*args: object, **kwargs: object) -> NoReturn:
        _ = args
        _ = kwargs
        raise real_chain.ChainUnavailableError("roster anchor unreadable")

    monkeypatch.setattr(real_chain, "read_roster_anchor", unavailable_chain)

    r = await client.post(f"/motions/{motion}/seal", headers=bearer(service_token()))
    assert r.status_code == status.HTTP_503_SERVICE_UNAVAILABLE
    assert r.json()["detail"] == "chain_unavailable"
