import asyncio
import contextlib
import json
import pathlib
import secrets
import time
import uuid
from datetime import UTC, datetime
from decimal import Decimal
from hashlib import sha256
from typing import NoReturn, cast

import httpx
import pytest
from eth_account import Account
from eth_account.datastructures import SignedMessage
from eth_account.messages import encode_defunct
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
from app.config import ANCHOR_READ_TIMEOUT_SECONDS, settings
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
from app.signing import decision_digest, sign
from tests.auth_helpers import bearer, service_token, user_token
from tests.conftest import MakeMotion, commit_stub
from tests.merkle_helpers import (
    fold_path,
    rebuild_leaf,
    rebuild_policy_leaf,
    rebuild_roster_leaf,
)
from tests.payloads import (
    DEFAULT_QUORUM_THRESHOLD,
    DEFAULT_THRESHOLD,
    MotionPayload,
    ReceiptResponseBody,
    RosterEntryPayload,
    RosterResponseBody,
    TallyResponseBody,
)
from tests.shell import needs_shell, run_python_verifier, run_shell_verifier
from verifier import rebuild_digest

SHARED_UNIT = uuid.UUID("d189490f-4895-4926-8422-16e958ef681c")
COOWNER_A = uuid.UUID("8aa0c58e-3f4d-4488-a178-68a855dd17fc")
COOWNER_B = uuid.UUID("4c97a9dc-6b29-4e79-9a6e-b4c03adb1045")
SINGLE_UNIT_C = uuid.UUID("1136c45e-d1d8-4ab5-8c67-70b51639e48b")
USER_C = uuid.UUID("fafea134-f720-4834-9855-35a9c2b8cc75")
SINGLE_UNIT_D = uuid.UUID("b0bc05df-fa78-41b1-a923-0cc13bf1d0f7")
USER_D = uuid.UUID("57496bfd-e18a-44b5-b6a8-b42c7dbe0b0a")
SILENT_UNIT = uuid.UUID("79dfa874-b2ef-4bfa-aa96-ee2504d5023d")
SILENT_USER = uuid.UUID("5642877f-1a37-4a2c-a9ba-5c3c6502eefa")


@needs_shell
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

    out, err, code = await run_shell_verifier(receipt.text)
    assert out == b"sealed root and digest are verified\n"
    assert err == b""
    assert code == 0, err.decode()

    out, err, code = await run_shell_verifier(
        receipt.text,
        settings.rpc_url,
        settings.anchor_contract_address,
    )
    assert out == b""
    assert err == b"--rpc, --contract and --chain-id must be provided together\n"
    assert code == 1, err.decode()

    out, err, code = await run_shell_verifier(
        receipt.text,
        settings.rpc_url,
        settings.anchor_contract_address,
        str(settings.chain_id),
    )
    assert out == b"sealed root, digest and on-chain commitment are verified\n"
    assert err == b""
    assert code == 0, err.decode()

    out, err, code = await run_shell_verifier(
        receipt.text,
        settings.rpc_url,
        settings.anchor_contract_address,
        str(settings.chain_id + 1),
    )
    assert out == b""
    assert err == b"chain id mismatch\n"
    assert code == 1, err.decode()

    receipt_data = cast(ReceiptResponseBody, receipt.json())
    receipt_data["choice"] = "yes"
    out, err, code = await run_shell_verifier(json.dumps(receipt_data))
    assert out == b""
    assert err == b"sealed root mismatch\n"
    assert code == 1, err.decode()

    receipt_data = cast(ReceiptResponseBody, receipt.json())
    receipt_data["tally_yes"] = "1000000.0000"
    out, err, code = await run_shell_verifier(json.dumps(receipt_data))
    assert out == b""
    assert err == b"digest mismatch\n"
    assert code == 1, err.decode()

    receipt_data = cast(ReceiptResponseBody, receipt.json())
    receipt_data["tally_yes"] = "250.00"
    out, err, code = await run_shell_verifier(json.dumps(receipt_data))
    assert out == b""
    assert err == b"input must have exactly 4 fractional digits (e.g., 123.4567)\n"
    assert code == 1, err.decode()

    forged_receipt = cast(ReceiptResponseBody, receipt.json())
    forged_receipt["tally_yes"] = "9.0000"

    forged_receipt["signed_decision"]["primitive"] = rebuild_digest(
        forged_receipt
    ).hex()
    out, err, code = await run_shell_verifier(
        json.dumps(forged_receipt),
        settings.rpc_url,
        settings.anchor_contract_address,
        str(settings.chain_id),
    )
    assert out == b""
    assert err == b"commitment mismatch\n"
    assert code == 1, err.decode()

    out, err, code = await run_shell_verifier(
        receipt.text,
        settings.rpc_url,
        "0x1111111111111111111111111111111111111111",
        str(settings.chain_id),
    )
    assert out == b""
    assert err == b"no contract at this address\n"
    assert code == 1, err.decode()

    unsealed = cast(ReceiptResponseBody, receipt.json())
    unsealed["motion_id"] = str(uuid.uuid4())
    unsealed["leaf_index"], unsealed["leaf_count"] = 0, 1
    unsealed["merkle_path"] = []
    unsealed["sealed_root"] = rebuild_leaf(unsealed).hex()
    unsealed["signed_decision"]["primitive"] = rebuild_digest(unsealed).hex()
    out, err, code = await run_shell_verifier(
        json.dumps(unsealed),
        settings.rpc_url,
        settings.anchor_contract_address,
        str(settings.chain_id),
    )
    assert out == b""
    assert err == b"motion never sealed\n"
    assert code == 1, err.decode()


SIGNER = real_chain.writer_address(settings.anchor_wallet_private_key)
WRONG_SIGNER = "0x70997970C51812dc3A010C7d01b50e0d17dc79C8"


async def test_receipt_verifier_with_python_oracle(
    client: AsyncClient, chain: AsyncWeb3[AsyncHTTPProvider], tmp_path: pathlib.Path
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

    out, err, code = await run_python_verifier(
        receipt.text, tmp_path, "--signer", SIGNER
    )
    assert (
        out
        == b"PASS -- Sealed root match\nPASS -- Digest match\nPASS -- Signature match\n"
    )
    assert err == b""
    assert code == 0, err.decode()

    out, err, code = await run_python_verifier(
        receipt.text,
        tmp_path,
        "--rpc",
        settings.rpc_url,
        "--contract",
        settings.anchor_contract_address,
        "--chain-id",
        str(settings.chain_id),
    )
    assert (
        out
        == b"PASS -- Sealed root match\nPASS -- Digest match\nPASS -- Chain id match\n"
        + b"PASS -- Signature match\nPASS -- Commitment match\n"
    )
    assert err == b""
    assert code == 0, err.decode()

    out, err, code = await run_python_verifier(
        receipt.text,
        tmp_path,
        "--rpc",
        settings.rpc_url,
        "--contract",
        settings.anchor_contract_address,
        "--chain-id",
        str(settings.chain_id),
        "--signer",
        SIGNER,
    )
    assert out == b""
    assert err.endswith(b"--signer and the chain triple are alternatives\n")
    assert code == 2, err.decode()

    out, err, code = await run_python_verifier(
        receipt.text,
        tmp_path,
    )
    assert out == b""
    assert err.endswith(b"--signer or the chain triple must be provided\n")
    assert code == 2, err.decode()

    out, err, code = await run_python_verifier(
        receipt.text,
        tmp_path,
        "--signer",
        WRONG_SIGNER,
    )
    assert out == b"PASS -- Sealed root match\nPASS -- Digest match\n"
    assert err.startswith(b"FAIL -- Signer mismatch: actual signer")
    assert code == 1, err.decode()

    out, err, code = await run_python_verifier(
        receipt.text,
        tmp_path,
        "--rpc",
        settings.rpc_url,
    )
    assert out == b""
    assert err.endswith(
        b"verifier.py: error: --rpc, --contract, and --chain-id must be "
        + b"used together.\n"
    )
    assert code == 2, err.decode()

    receipt_data = cast(ReceiptResponseBody, receipt.json())
    receipt_data["tally_yes"] = "1000000.0000"
    out, err, code = await run_python_verifier(
        json.dumps(receipt_data), tmp_path, "--signer", SIGNER
    )
    assert out == b"PASS -- Sealed root match\n"
    assert err.startswith(b"FAIL -- Digest mismatch: rebuilt digest")
    assert code == 1, err.decode()

    receipt_data = cast(ReceiptResponseBody, receipt.json())
    receipt_data["tally_yes"] = "9.0000"
    receipt_data["signed_decision"]["primitive"] = rebuild_digest(receipt_data).hex()
    out, err, code = await run_python_verifier(
        json.dumps(receipt_data), tmp_path, "--signer", SIGNER
    )
    assert out == b"PASS -- Sealed root match\nPASS -- Digest match\n"
    assert err.startswith(b"FAIL -- Signer mismatch:")
    assert code == 1, err.decode()

    out, err, code = await run_python_verifier(
        receipt.text,
        tmp_path,
        "--rpc",
        settings.rpc_url,
        "--contract",
        settings.anchor_contract_address,
        "--chain-id",
        str(settings.chain_id + 1),
    )
    assert out == b"PASS -- Sealed root match\nPASS -- Digest match\n"
    assert err.startswith(b"FAIL -- Chain ID mismatch:")
    assert code == 1, err.decode()

    receipt_data = cast(ReceiptResponseBody, receipt.json())
    receipt_data["tally_yes"] = "9.0000"
    receipt_data["signed_decision"]["primitive"] = rebuild_digest(receipt_data).hex()
    sig = cast(
        SignedMessage,
        Account.sign_message(
            encode_defunct(bytes.fromhex(receipt_data["signed_decision"]["primitive"])),
            settings.anchor_wallet_private_key,
        ),
    )
    receipt_data["signed_decision"]["signature"] = sig.signature.hex()
    out, err, code = await run_python_verifier(
        json.dumps(receipt_data),
        tmp_path,
        "--rpc",
        settings.rpc_url,
        "--contract",
        settings.anchor_contract_address,
        "--chain-id",
        str(settings.chain_id),
    )
    assert out.endswith(b"PASS -- Signature match\n")
    assert err.startswith(b"FAIL -- Commitment mismatch:")
    assert code == 1, err.decode()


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
        "leaf_count",
        "anchored_tx",
        "sealed_at",
        "signed_decision",
        "roster_root",
        "threshold",
        "quorum_basis",
        "quorum_threshold",
    }

    assert tally_data["leaf_count"] == 3
    for unit in {SHARED_UNIT, SINGLE_UNIT_C, SINGLE_UNIT_D}:
        receipt = await client.get(
            f"/motions/{motion_id}/receipt/{unit}",
            headers=bearer(service_token()),
        )
        assert receipt.status_code == status.HTTP_200_OK
        assert receipt.json()["leaf_count"] == tally_data["leaf_count"]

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

    assert built == receipt_data["sealed_root"]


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
        value: bytes,
        key: str,
        chain_id: int,
        *,
        nonce_lock: asyncio.Lock,
    ):
        _ = await real_commit(
            w3, contract, motion_id, kind, value, key, chain_id, nonce_lock=nonce_lock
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
        value: bytes,
        key: str,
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
            key,
            chain_id,
            nonce_lock=nonce_lock,
        )
        roster_commitment_id = await db_session.scalar(
            select(RosterCommitment.id).where(RosterCommitment.motion_id == motion_id)
        )
        db_session.add(
            Decision(
                motion_id=motion_id,
                roster_commitment_id=roster_commitment_id,
                outcome=Outcome.no_quorum,
                tally_yes=Decimal("0"),
                tally_no=Decimal("0"),
                quorum_met=False,
                sealed_root=sha256(b"").digest().hex(),
                anchored_tx=receipt["transactionHash"].hex(),
                sealed_at=datetime.now(UTC),
                signature="",
                preimage_version=1,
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
    assert decisions[0].outcome == Outcome.no_quorum
    assert decisions[0].tally_yes == Decimal("0")


@pytest.mark.usefixtures("chain")
async def test_disagreeing_proof_row_conflict_rejected(
    client: AsyncClient,
    monkeypatch: pytest.MonkeyPatch,
    db_session: AsyncSession,
):
    real_commit: real_chain.Commit = real_chain.commit

    @commit_stub
    async def anchor_then_lose_the_race(
        w3: AsyncWeb3[AsyncHTTPProvider],
        contract: AsyncContract,
        motion_id: uuid.UUID,
        kind: real_chain.Kind,
        value: bytes,
        key: str,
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
            key,
            chain_id,
            nonce_lock=nonce_lock,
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
                sealed_root=sha256(b"").digest().hex(),
                anchored_tx=receipt["transactionHash"].hex(),
                sealed_at=datetime.now(UTC),
                signature="",
                preimage_version=1,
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
    assert r2.status_code == status.HTTP_409_CONFLICT
    assert (
        r2.json()["detail"]
        == "motion already has a proof row with a different commitment"
    )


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

    assert r2.status_code == r3.status_code == status.HTTP_200_OK, (
        f"{r2.text} {r3.text}"
    )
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
    assert seal.status_code == status.HTTP_500_INTERNAL_SERVER_ERROR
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
    ] + [rebuild_policy_leaf(str(motion), "0.5000", QuorumBasis.headcount, "0.5000")]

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
async def test_a_bumped_preimage_version_no_longer_verifies(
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

    cast_coowner_a = await client.post(
        f"/motions/{motion}/ballots",
        json={"choice": "yes", "unit_id": str(SHARED_UNIT)},
        headers=bearer(user_token(COOWNER_A)),
    )
    assert cast_coowner_a.status_code == status.HTTP_201_CREATED

    seal = await client.post(f"/motions/{motion}/seal", headers=bearer(service_token()))
    assert seal.status_code == status.HTTP_200_OK

    async with sessionmaker_factory() as editor:
        _ = await editor.execute(
            update(Decision)
            .where(Decision.motion_id == motion)
            .values(preimage_version=2)
        )
        await editor.commit()

    tally = await client.get(
        f"/motions/{motion}/tally", headers=bearer(service_token())
    )
    assert tally.status_code == status.HTTP_500_INTERNAL_SERVER_ERROR
    assert tally.json()["detail"] == "could not verify decision digest signature"

    rec = await client.get(
        f"/motions/{motion}/receipt/{SHARED_UNIT}", headers=bearer(service_token())
    )
    assert rec.status_code == status.HTTP_500_INTERNAL_SERVER_ERROR
    assert rec.json()["detail"] == "could not verify decision digest signature"


@pytest.mark.usefixtures("chain")
async def test_tampered_signature_no_longer_verifies(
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

    cast_coowner_a = await client.post(
        f"/motions/{motion}/ballots",
        json={"choice": "yes", "unit_id": str(SHARED_UNIT)},
        headers=bearer(user_token(COOWNER_A)),
    )
    assert cast_coowner_a.status_code == status.HTTP_201_CREATED

    seal = await client.post(f"/motions/{motion}/seal", headers=bearer(service_token()))
    assert seal.status_code == status.HTTP_200_OK

    async with sessionmaker_factory() as editor:
        _ = await editor.execute(
            update(Decision)
            .where(Decision.motion_id == motion)
            .values(sealed_root=secrets.token_bytes(32).hex())
        )
        await editor.commit()

    tally = await client.get(
        f"/motions/{motion}/tally", headers=bearer(service_token())
    )
    assert tally.status_code == status.HTTP_500_INTERNAL_SERVER_ERROR
    assert tally.json()["detail"] == "could not verify decision digest signature"

    rec = await client.get(
        f"/motions/{motion}/receipt/{SHARED_UNIT}", headers=bearer(service_token())
    )
    assert rec.status_code == status.HTTP_500_INTERNAL_SERVER_ERROR
    assert rec.json()["detail"] == "rebuilt and provided root do not match"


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
                preimage_version=1,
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


@pytest.mark.usefixtures("chain")
async def test_anchor_under_seal_root_equals_digest_recomputed_from_stored_decision(
    client: AsyncClient,
    sessionmaker_factory: async_sessionmaker[AsyncSession],
    contract: AsyncContract,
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

    casts_coowner_a = await client.post(
        f"/motions/{motion}/ballots",
        json={"choice": "yes", "unit_id": str(SHARED_UNIT)},
        headers=bearer(user_token(COOWNER_A)),
    )
    assert casts_coowner_a.status_code == status.HTTP_201_CREATED

    seal = await client.post(f"/motions/{motion}/seal", headers=bearer(service_token()))
    assert seal.status_code == status.HTTP_200_OK

    async with sessionmaker_factory() as checker:
        d = await checker.scalar(select(Decision).where(Decision.motion_id == motion))
        assert d is not None

        rc = await checker.scalar(
            select(RosterCommitment).where(RosterCommitment.motion_id == motion)
        )
        assert rc is not None

        m = await checker.scalar(select(Motion).where(Motion.id == motion))
        assert m is not None

        recomputed = decision_digest(
            motion,
            real_chain.Kind.SEALED_ROOT,
            d.preimage_version,
            bytes.fromhex(rc.merkle_root),
            bytes.fromhex(d.sealed_root),
            m.threshold,
            m.quorum_basis,
            m.quorum_threshold,
            d.tally_yes,
            d.tally_no,
            d.quorum_met,
            d.outcome,
        )

        anchored = cast(
            bytes,
            await contract.functions.commitments(
                real_chain.to_subject_id(motion), real_chain.Kind.SEALED_ROOT
            ).call(),
        )

        assert anchored == recomputed
        assert anchored != bytes.fromhex(d.sealed_root)


@pytest.mark.usefixtures("chain")
async def test_direct_mutation_after_seal_makes_digest_differ_from_anchor(
    client: AsyncClient,
    sessionmaker_factory: async_sessionmaker[AsyncSession],
    contract: AsyncContract,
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

    casts_coowner_a = await client.post(
        f"/motions/{motion}/ballots",
        json={"choice": "yes", "unit_id": str(SHARED_UNIT)},
        headers=bearer(user_token(COOWNER_A)),
    )
    assert casts_coowner_a.status_code == status.HTTP_201_CREATED

    seal = await client.post(f"/motions/{motion}/seal", headers=bearer(service_token()))
    assert seal.status_code == status.HTTP_200_OK

    async with sessionmaker_factory() as editor:
        original_tally_yes = await editor.scalar(
            select(Decision.tally_yes).where(Decision.motion_id == motion)
        )
        assert original_tally_yes is not None
        _ = await editor.execute(
            update(Decision)
            .where(Decision.motion_id == motion)
            .values(tally_yes=original_tally_yes + 1)
        )
        await editor.commit()

    async with sessionmaker_factory() as checker:
        d = await checker.scalar(select(Decision).where(Decision.motion_id == motion))
        assert d is not None

        rc = await checker.scalar(
            select(RosterCommitment).where(RosterCommitment.motion_id == motion)
        )
        assert rc is not None

        m = await checker.scalar(select(Motion).where(Motion.id == motion))
        assert m is not None

        recomputed_from_updated_row = decision_digest(
            motion,
            real_chain.Kind.SEALED_ROOT,
            d.preimage_version,
            bytes.fromhex(rc.merkle_root),
            bytes.fromhex(d.sealed_root),
            m.threshold,
            m.quorum_basis,
            m.quorum_threshold,
            d.tally_yes,
            d.tally_no,
            d.quorum_met,
            d.outcome,
        )

        recomputed_from_original_values = decision_digest(
            motion,
            real_chain.Kind.SEALED_ROOT,
            d.preimage_version,
            bytes.fromhex(rc.merkle_root),
            bytes.fromhex(d.sealed_root),
            m.threshold,
            m.quorum_basis,
            m.quorum_threshold,
            original_tally_yes,
            d.tally_no,
            d.quorum_met,
            d.outcome,
        )

        anchored = cast(
            bytes,
            await contract.functions.commitments(
                real_chain.to_subject_id(motion), real_chain.Kind.SEALED_ROOT
            ).call(),
        )

        assert anchored != recomputed_from_updated_row
        assert anchored == recomputed_from_original_values

        tally = await client.get(
            f"/motions/{motion}/tally", headers=bearer(service_token())
        )
        assert tally.status_code == status.HTTP_500_INTERNAL_SERVER_ERROR
        assert tally.json()["detail"] == "could not verify decision digest signature"

        rec = await client.get(
            f"/motions/{motion}/receipt/{SHARED_UNIT}", headers=bearer(service_token())
        )
        assert rec.status_code == status.HTTP_500_INTERNAL_SERVER_ERROR
        assert rec.json()["detail"] == "could not verify decision digest signature"


OTHER_KEY = "0x59c6995e998f97a5a0044966f0945389dc9e86dae88c7a8412f4603b6b78690d"


async def test_seal_fails_with_wrong_signature(
    client: AsyncClient,
    contract: AsyncContract,
    monkeypatch: pytest.MonkeyPatch,
    sessionmaker_factory: async_sessionmaker[AsyncSession],
):

    def sign_with_wrong_key(primitive: bytes, _key: str) -> bytes:
        return sign(primitive, OTHER_KEY)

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

    casts_coowner_a = await client.post(
        f"/motions/{motion}/ballots",
        json={"choice": "yes", "unit_id": str(SHARED_UNIT)},
        headers=bearer(user_token(COOWNER_A)),
    )
    assert casts_coowner_a.status_code == status.HTTP_201_CREATED

    monkeypatch.setattr("app.routers.motion.sign", sign_with_wrong_key)

    seal = await client.post(f"/motions/{motion}/seal", headers=bearer(service_token()))
    assert seal.status_code == status.HTTP_500_INTERNAL_SERVER_ERROR
    assert seal.json()["detail"] == "could not verify decision digest signature"

    assert (
        await contract.functions.commitments(motion.bytes.ljust(32, b"\x00"), 1).call()
        == b"\x00" * 32
    )

    async with sessionmaker_factory() as checker:
        assert (
            await checker.scalar(select(Decision).where(Decision.motion_id == motion))
            is None
        )


@pytest.mark.usefixtures("chain")
async def test_post_open_edit_to_motion_policy_is_rejected(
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

    casts_coowner_a = await client.post(
        f"/motions/{motion}/ballots",
        json={"choice": "yes", "unit_id": str(SHARED_UNIT)},
        headers=bearer(user_token(COOWNER_A)),
    )
    assert casts_coowner_a.status_code == status.HTTP_201_CREATED

    async with sessionmaker_factory() as editor:
        _ = await editor.execute(
            update(Motion)
            .where(Motion.id == motion)
            .values(threshold=Decimal("0.9000"))
        )
        await editor.commit()

    seal = await client.post(f"/motions/{motion}/seal", headers=bearer(service_token()))
    assert seal.status_code == status.HTTP_409_CONFLICT
    assert seal.json()["detail"] == "roster_diverged_from_anchor"

    r = await client.get(f"/motions/{motion}/roster", headers=bearer(service_token()))
    assert r.status_code == status.HTTP_500_INTERNAL_SERVER_ERROR
    assert r.json()["detail"] == "rebuilt and provided root do not match"


async def test_the_read_on_the_anchor_path_fails(
    client: AsyncClient,
    contract: AsyncContract,
    chain: AsyncWeb3[AsyncHTTPProvider],
    sessionmaker_factory: async_sessionmaker[AsyncSession],
    dead_url: str,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    motion = uuid.uuid4()

    roster: list[RosterEntryPayload] = [
        {
            "user_id": str(COOWNER_A),
            "unit_id": str(SHARED_UNIT),
            "weight": "2.5",
        }
    ]

    open_motion = await _open(client=client, motion_id=motion, roster=roster)
    assert open_motion.status_code == status.HTTP_200_OK

    roster_anchor = await real_chain.read_roster_anchor(contract, motion_id=motion)

    async def read_roster_anchor_stub(*args: object, **kwargs: object) -> bytes:
        _ = args
        _ = kwargs
        return roster_anchor

    monkeypatch.setattr(real_chain, "read_roster_anchor", read_roster_anchor_stub)

    monkeypatch.setattr(chain.provider, "endpoint_uri", dead_url)

    r = await asyncio.wait_for(
        client.post(f"/motions/{motion}/seal", headers=bearer(service_token())), 10
    )
    assert r.status_code == status.HTTP_503_SERVICE_UNAVAILABLE
    assert r.json()["detail"] == "chain_unavailable"

    async with sessionmaker_factory() as checker:
        motion_status = await checker.scalar(
            select(Motion.motion_status).where(Motion.id == motion)
        )
        assert motion_status == MotionStatus.sealing

        decision = await checker.scalar(
            select(Decision).where(Decision.motion_id == motion)
        )
        assert decision is None
