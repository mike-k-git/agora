import asyncio
import secrets
import uuid
from collections.abc import AsyncGenerator, Mapping
from contextlib import asynccontextmanager
from dataclasses import dataclass
from decimal import Decimal
from pathlib import PurePosixPath
from typing import NoReturn, cast

import pytest
from eth_account import Account
from eth_account.signers.local import LocalAccount
from fastapi import status
from httpx import AsyncClient
from pydantic import JsonValue
from sqlalchemy import delete, select, update
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker
from web3 import AsyncHTTPProvider, AsyncWeb3
from web3.contract import AsyncContract
from web3.types import TxReceipt

from app import chain as real_chain
from app.config import settings
from app.main import app
from app.models import Motion, MotionStatus, RosterCommitment, RosterEntry
from app.schemas import RosterRow
from tests.conftest import MakeMotion, MakeTombstone, commit_stub
from tests.contract.loader import auth_headers
from tests.contract.models import Auth


@dataclass(frozen=True)
class Ctx:
    client: AsyncClient
    db_session: AsyncSession
    sessionmaker_factory: async_sessionmaker[AsyncSession]
    chain: AsyncWeb3[AsyncHTTPProvider]
    contract: AsyncContract
    make_motion: MakeMotion
    monkeypatch: pytest.MonkeyPatch
    motion_id: uuid.UUID
    body: Mapping[str, JsonValue]
    open_body: Mapping[str, JsonValue]
    request_path: str
    make_tombstone: MakeTombstone


@asynccontextmanager
async def new_motion(_ctx: Ctx) -> AsyncGenerator[None]:
    yield


async def _open(ctx: Ctx, body: Mapping[str, JsonValue]) -> None:
    response = await ctx.client.post(
        "/motions/open",
        json=body,
        headers=auth_headers(Auth.SERVICE),
    )
    assert response.status_code == status.HTTP_200_OK


async def _cancel(ctx: Ctx) -> None:
    response = await ctx.client.post(
        f"/motions/{ctx.motion_id}/cancel",
        headers=auth_headers(Auth.SERVICE),
    )
    assert response.status_code == status.HTTP_204_NO_CONTENT


@asynccontextmanager
async def opened_with_the_same_body(ctx: Ctx) -> AsyncGenerator[None]:
    await _open(ctx, ctx.body)
    yield


@asynccontextmanager
async def opened_with_another_threshold(ctx: Ctx) -> AsyncGenerator[None]:
    await _open(ctx, {**ctx.body, "threshold": "0.5001"})
    yield


@asynccontextmanager
async def opened_with_another_roster(ctx: Ctx) -> AsyncGenerator[None]:
    await _open(
        ctx,
        {
            **ctx.body,
            "roster": [
                {
                    "user_id": "07f5e7d8-51aa-4c78-ba16-c0e7d5fa6c57",
                    "unit_id": "ba3e57e1-3845-469e-bcce-afcab060fd98",
                    "weight": "1.0000",
                }
            ],
        },
    )
    yield


@asynccontextmanager
async def cancelled_with_a_proof_row(ctx: Ctx) -> AsyncGenerator[None]:
    await _open(ctx, ctx.open_body)
    await _cancel(ctx)
    yield


@asynccontextmanager
async def cancelled_with_the_root_on_chain(ctx: Ctx) -> AsyncGenerator[None]:
    await _open(ctx, ctx.body)
    async with ctx.sessionmaker_factory() as editor:
        _ = await editor.execute(
            delete(RosterCommitment).where(RosterCommitment.motion_id == ctx.motion_id)
        )
        _ = await editor.execute(
            update(Motion)
            .where(Motion.id == ctx.motion_id)
            .values(motion_status=MotionStatus.anchoring)
        )
        await editor.commit()
    await _cancel(ctx)
    yield


@asynccontextmanager
async def another_root_on_chain(ctx: Ctx) -> AsyncGenerator[None]:
    _ = await real_chain.commit(
        ctx.chain,
        ctx.contract,
        ctx.motion_id,
        real_chain.Kind.ROSTER_ROOT,
        secrets.token_bytes(32),
        settings.anchor_wallet_private_key,
        settings.chain_id,
        nonce_lock=cast(asyncio.Lock, app.state.nonce_lock),
    )
    yield


@asynccontextmanager
async def proof_row_with_another_root(ctx: Ctx) -> AsyncGenerator[None]:
    real_commit: real_chain.Commit = real_chain.commit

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
        ctx.db_session.add(
            RosterCommitment(
                motion_id=motion_id,
                merkle_root=(b"\x00" * 32).hex(),
                signature="",
                anchored_tx=receipt["transactionHash"].hex(),
                preimage_version=1,
            )
        )
        _ = await ctx.db_session.execute(
            update(Motion)
            .where(Motion.id == motion_id)
            .values(motion_status=MotionStatus.open)
        )
        await ctx.db_session.commit()
        return receipt

    ctx.monkeypatch.setattr(real_chain, "commit", anchor_then_lose_the_race)
    yield


@asynccontextmanager
async def cancelled_with_split_weights(ctx: Ctx) -> AsyncGenerator[None]:
    _ = await ctx.make_motion(
        id=ctx.motion_id,
        motion_status=MotionStatus.cancelled,
        roster=[
            RosterRow(
                user_id=uuid.UUID("8ca04698-cf94-4d78-8e3d-60faaef7df7a"),
                unit_id=uuid.UUID("b2600a21-884b-49f4-8382-40e1cfc5a378"),
                weight=Decimal("1.0000"),
            ),
            RosterRow(
                user_id=uuid.UUID("35085206-027e-4c12-9c5e-d51cc7c27caa"),
                unit_id=uuid.UUID("b2600a21-884b-49f4-8382-40e1cfc5a378"),
                weight=Decimal("2.0000"),
            ),
        ],
    )
    yield


@asynccontextmanager
async def anchor_reverts(ctx: Ctx) -> AsyncGenerator[None]:
    tx_hash = secrets.token_bytes(32)

    async def swallow_broadcast(*args: object, **kwargs: object):
        _ = args
        _ = kwargs
        return tx_hash

    async def reverted_receipt(*args: object, **kwargs: object):
        _ = args
        _ = kwargs
        return {"status": 0, "transactionHash": tx_hash}

    ctx.monkeypatch.setattr(ctx.chain.eth, "send_raw_transaction", swallow_broadcast)
    ctx.monkeypatch.setattr(
        ctx.chain.eth, "wait_for_transaction_receipt", reverted_receipt
    )
    yield


@asynccontextmanager
async def broadcast_fails(ctx: Ctx) -> AsyncGenerator[None]:
    @commit_stub
    async def die_before_broadcast(*args: object, **kwargs: object) -> NoReturn:
        _ = args
        _ = kwargs
        raise RuntimeError("broadcast fails")

    ctx.monkeypatch.setattr(real_chain, "commit", die_before_broadcast)
    yield


@asynccontextmanager
async def motion_row_locked(ctx: Ctx) -> AsyncGenerator[None]:
    await _open(ctx, ctx.open_body)
    async with ctx.sessionmaker_factory() as competitor:
        _ = await competitor.execute(
            select(Motion).where(Motion.id == ctx.motion_id).with_for_update(read=True)
        )
        yield


@asynccontextmanager
async def wallet_drained(ctx: Ctx) -> AsyncGenerator[None]:
    account = cast(LocalAccount, Account.from_key(settings.anchor_wallet_private_key))
    before = await ctx.chain.eth.get_balance(account.address)
    _ = await ctx.chain.provider.make_request(
        "anvil_setBalance", [account.address, "0x0"]
    )
    try:
        yield
    finally:
        _ = await ctx.chain.provider.make_request(
            "anvil_setBalance", [account.address, hex(before)]
        )


def _text(ctx: Ctx, key: str) -> str:
    raw = ctx.body[key]
    assert isinstance(raw, str)
    return raw


def _event_id(ctx: Ctx) -> uuid.UUID:
    return uuid.UUID(PurePosixPath(ctx.request_path).name)


@asynccontextmanager
async def nothing_erased(_ctx: Ctx) -> AsyncGenerator[None]:
    yield


@asynccontextmanager
async def event_recorded(ctx: Ctx) -> AsyncGenerator[None]:
    _ = await ctx.make_tombstone(
        event_id=_event_id(ctx),
        subject_id=uuid.UUID(_text(ctx, "subjectId")),
        erased_at=_text(ctx, "erasedAt"),
    )
    yield


@asynccontextmanager
async def subject_erased_under_another_event(ctx: Ctx) -> AsyncGenerator[None]:
    _ = await ctx.make_tombstone(
        event_id=uuid.UUID("7dfb06e8-4a05-4328-a19d-f6585c402fc0"),
        subject_id=uuid.UUID(_text(ctx, "subjectId")),
        erased_at=_text(ctx, "erasedAt"),
    )
    yield


@asynccontextmanager
async def event_recorded_with_other_fields(ctx: Ctx) -> AsyncGenerator[None]:
    other = "2026-08-12T10:00:00.000Z"
    assert _text(ctx, "erasedAt") != other
    _ = await ctx.make_tombstone(
        event_id=_event_id(ctx),
        subject_id=uuid.UUID(_text(ctx, "subjectId")),
        erased_at=other,
    )
    yield


@asynccontextmanager
async def roster_row_locked(ctx: Ctx) -> AsyncGenerator[None]:
    subject_id = uuid.UUID(_text(ctx, "subjectId"))
    _ = await ctx.make_motion(
        id=ctx.motion_id,
        roster=[
            RosterRow(
                user_id=subject_id,
                unit_id=uuid.uuid4(),
                weight=Decimal("1.0000"),
            )
        ],
    )
    async with ctx.sessionmaker_factory() as competitor:
        _ = await competitor.execute(
            select(RosterEntry)
            .where(
                RosterEntry.motion_id == ctx.motion_id,
                RosterEntry.user_id == subject_id,
            )
            .with_for_update(read=True)
        )
        yield


@asynccontextmanager
async def opened(ctx: Ctx) -> AsyncGenerator[None]:
    await _open(ctx, ctx.open_body)
    yield


@asynccontextmanager
async def sealing(ctx: Ctx) -> AsyncGenerator[None]:
    await _open(ctx, ctx.open_body)
    async with ctx.sessionmaker_factory() as editor:
        _ = await editor.execute(
            update(Motion)
            .where(Motion.id == ctx.motion_id)
            .values(motion_status=MotionStatus.sealing)
        )
        await editor.commit()
    yield


@asynccontextmanager
async def anchoring_after_insufficient_funds(ctx: Ctx) -> AsyncGenerator[None]:
    async with wallet_drained(ctx):
        response = await ctx.client.post(
            "/motions/open",
            json=ctx.open_body,
            headers=auth_headers(Auth.SERVICE),
        )
        assert response.status_code == status.HTTP_503_SERVICE_UNAVAILABLE
        assert response.json()["detail"] == (
            "anchor wallet has insufficient funds, motion is in 'anchoring'"
        )
    yield


STATES = {
    "new_motion": new_motion,
    "opened_with_the_same_body": opened_with_the_same_body,
    "opened_with_another_threshold": opened_with_another_threshold,
    "opened_with_another_roster": opened_with_another_roster,
    "cancelled_with_a_proof_row": cancelled_with_a_proof_row,
    "cancelled_with_the_root_on_chain": cancelled_with_the_root_on_chain,
    "another_root_on_chain": another_root_on_chain,
    "proof_row_with_another_root": proof_row_with_another_root,
    "cancelled_with_split_weights": cancelled_with_split_weights,
    "anchor_reverts": anchor_reverts,
    "broadcast_fails": broadcast_fails,
    "motion_row_locked": motion_row_locked,
    "wallet_drained": wallet_drained,
    "nothing_erased": nothing_erased,
    "event_recorded": event_recorded,
    "subject_erased_under_another_event": subject_erased_under_another_event,
    "event_recorded_with_other_fields": event_recorded_with_other_fields,
    "roster_row_locked": roster_row_locked,
    "opened": opened,
    "sealing": sealing,
    "anchoring_after_insufficient_funds": anchoring_after_insufficient_funds,
}
