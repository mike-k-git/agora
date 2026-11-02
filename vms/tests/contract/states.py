import asyncio
import secrets
import uuid
from collections.abc import AsyncGenerator, Callable, Mapping
from contextlib import AbstractAsyncContextManager, asynccontextmanager
from dataclasses import dataclass
from datetime import UTC, datetime
from decimal import Decimal
from hashlib import sha256
from pathlib import PurePosixPath
from typing import NoReturn, cast

import pytest
from eth_account import Account
from eth_account.signers.local import LocalAccount
from fastapi import status
from httpx import AsyncClient
from pydantic import JsonValue
from sqlalchemy import CursorResult, Delete, Update, delete, insert, select, update
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker
from web3 import AsyncHTTPProvider, AsyncWeb3
from web3.contract import AsyncContract
from web3.types import TxReceipt

from app import chain as real_chain
from app.config import settings
from app.deps import get_contract
from app.main import app
from app.models import (
    BallotEvent,
    Decision,
    Motion,
    MotionStatus,
    Outcome,
    RosterCommitment,
    RosterEntry,
)
from app.schemas import CastChoice, RosterRow
from tests.auth_helpers import bearer, user_token
from tests.conftest import DeadContract, MakeMotion, MakeTombstone, commit_stub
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


async def _seal(ctx: Ctx) -> None:
    response = await ctx.client.post(
        f"/motions/{ctx.motion_id}/seal",
        headers=auth_headers(Auth.SERVICE),
    )
    assert response.status_code == status.HTTP_200_OK


def _after_open(
    state: Callable[[Ctx], AbstractAsyncContextManager[None]],
) -> Callable[[Ctx], AbstractAsyncContextManager[None]]:
    @asynccontextmanager
    async def composed(ctx: Ctx) -> AsyncGenerator[None]:
        await _open(ctx, ctx.open_body)
        async with state(ctx):
            yield

    return composed


async def _edit_one_row(ctx: Ctx, statement: Update | Delete) -> None:
    async with ctx.sessionmaker_factory() as editor:
        rows = cast(CursorResult[tuple[()]], await editor.execute(statement))
        assert rows.rowcount == 1, rows.rowcount
        await editor.commit()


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


@asynccontextmanager
async def sealed(ctx: Ctx) -> AsyncGenerator[None]:
    await _open(ctx, ctx.open_body)
    await _seal(ctx)
    yield


opened_with_a_reverting_anchor = _after_open(anchor_reverts)
opened_with_a_drained_wallet = _after_open(wallet_drained)
opened_with_a_failing_broadcast = _after_open(broadcast_fails)

_SECOND_CO_OWNER = uuid.UUID("f55b38da-ed80-41f9-9cc1-97def1b88987")
_SINGLE_UNIT = uuid.UUID("899c4aeb-0d43-45a0-8425-b21ed5ab57c8")
_SHARED_UNIT = uuid.UUID("674d9051-de44-48a2-970d-b76e506a4567")


async def _cast(ctx: Ctx, user: uuid.UUID, choice: CastChoice) -> None:
    response = await ctx.client.post(
        f"/motions/{ctx.motion_id}/ballots",
        json={"unit_id": str(_SHARED_UNIT), "choice": choice},
        headers=bearer(user_token(user)),
    )
    assert response.status_code == status.HTTP_201_CREATED


async def _withdraw(ctx: Ctx, user: uuid.UUID) -> None:
    response = await ctx.client.delete(
        f"/motions/{ctx.motion_id}/ballots/{_SHARED_UNIT}",
        headers=bearer(user_token(user)),
    )
    assert response.status_code == status.HTTP_204_NO_CONTENT


@asynccontextmanager
async def co_owner_voted_yes(ctx: Ctx) -> AsyncGenerator[None]:
    await _open(ctx, ctx.open_body)
    await _cast(ctx, _SECOND_CO_OWNER, CastChoice.yes)
    yield


@asynccontextmanager
async def co_owner_voted_no(ctx: Ctx) -> AsyncGenerator[None]:
    await _open(ctx, ctx.open_body)
    await _cast(ctx, _SECOND_CO_OWNER, CastChoice.no)
    yield


@asynccontextmanager
async def co_owner_withdrew(ctx: Ctx) -> AsyncGenerator[None]:
    await _open(ctx, ctx.open_body)
    await _cast(ctx, _SECOND_CO_OWNER, CastChoice.yes)
    await _withdraw(ctx, _SECOND_CO_OWNER)
    yield


@asynccontextmanager
async def roster_edited_after_open(ctx: Ctx) -> AsyncGenerator[None]:
    await _open(ctx, ctx.open_body)
    async with ctx.sessionmaker_factory() as editor:
        _ = await editor.execute(
            update(RosterEntry)
            .where(
                RosterEntry.motion_id == ctx.motion_id,
                RosterEntry.unit_id == _SINGLE_UNIT,
            )
            .values(weight=Decimal("2.000"))
        )
        await editor.commit()
    yield


@asynccontextmanager
async def co_owner_weights_disagree(ctx: Ctx) -> AsyncGenerator[None]:
    await _open(ctx, ctx.open_body)
    async with ctx.sessionmaker_factory() as editor:
        _ = await editor.execute(
            update(RosterEntry)
            .where(
                RosterEntry.motion_id == ctx.motion_id,
                RosterEntry.user_id == _SECOND_CO_OWNER,
            )
            .values(weight=Decimal("2.000"))
        )
        await editor.commit()
    yield


@asynccontextmanager
async def another_decision_on_chain(ctx: Ctx) -> AsyncGenerator[None]:
    await _open(ctx, ctx.open_body)
    _ = await real_chain.commit(
        ctx.chain,
        ctx.contract,
        ctx.motion_id,
        real_chain.Kind.SEALED_ROOT,
        secrets.token_bytes(32),
        settings.anchor_wallet_private_key,
        settings.chain_id,
        nonce_lock=cast(asyncio.Lock, app.state.nonce_lock),
    )
    yield


@asynccontextmanager
async def decision_row_with_another_digest(ctx: Ctx) -> AsyncGenerator[None]:
    await _open(ctx, ctx.open_body)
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
        roster_commitment_id = await ctx.db_session.scalar(
            select(RosterCommitment.id).where(RosterCommitment.motion_id == motion_id)
        )
        ctx.db_session.add(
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
        _ = await ctx.db_session.execute(
            update(Motion)
            .where(Motion.id == motion_id)
            .values(motion_status=MotionStatus.sealed)
        )
        await ctx.db_session.commit()
        return receipt

    ctx.monkeypatch.setattr(real_chain, "commit", anchor_then_lose_the_race)
    yield


@asynccontextmanager
async def roster_anchor_unreadable(ctx: Ctx) -> AsyncGenerator[None]:
    await _open(ctx, ctx.open_body)

    async def unavailable_chain(*args: object, **kwargs: object) -> NoReturn:
        _ = args
        _ = kwargs
        raise real_chain.ChainUnavailableError("roster anchor unreadable")

    ctx.monkeypatch.setattr(real_chain, "read_roster_anchor", unavailable_chain)
    yield


@asynccontextmanager
async def roster_commitment_not_on_chain(ctx: Ctx) -> AsyncGenerator[None]:
    _ = await ctx.make_motion(id=ctx.motion_id)
    async with ctx.sessionmaker_factory() as editor:
        _ = await editor.execute(
            insert(RosterCommitment).values(
                id=uuid.uuid4(),
                motion_id=ctx.motion_id,
                merkle_root=secrets.token_hex(32),
                signature=secrets.token_hex(32),
                anchored_tx=secrets.token_hex(32),
                preimage_version=1,
            )
        )
        await editor.commit()
    yield


@asynccontextmanager
async def sealed_with_one_ballot(ctx: Ctx) -> AsyncGenerator[None]:
    async with co_owner_voted_yes(ctx):
        await _seal(ctx)
        yield


@asynccontextmanager
async def sealed_with_one_no(ctx: Ctx) -> AsyncGenerator[None]:
    async with co_owner_voted_no(ctx):
        await _seal(ctx)
        yield


@asynccontextmanager
async def sealed_after_a_withdrawal(ctx: Ctx) -> AsyncGenerator[None]:
    async with co_owner_withdrew(ctx):
        await _seal(ctx)
        yield


@asynccontextmanager
async def sealed_without_a_decision(ctx: Ctx) -> AsyncGenerator[None]:
    async with sealed_with_one_ballot(ctx):
        await _edit_one_row(
            ctx, delete(Decision).where(Decision.motion_id == ctx.motion_id)
        )
        yield


@asynccontextmanager
async def sealed_with_another_sealed_root(ctx: Ctx) -> AsyncGenerator[None]:
    async with sealed_with_one_ballot(ctx):
        await _edit_one_row(
            ctx,
            update(Decision)
            .where(Decision.motion_id == ctx.motion_id)
            .values(sealed_root=secrets.token_hex(32)),
        )
        yield


@asynccontextmanager
async def sealed_with_an_empty_roster_root(ctx: Ctx) -> AsyncGenerator[None]:
    async with sealed_with_one_ballot(ctx):
        await _edit_one_row(
            ctx,
            update(RosterCommitment)
            .where(RosterCommitment.motion_id == ctx.motion_id)
            .values(merkle_root=""),
        )
        yield


@asynccontextmanager
async def sealed_with_another_signature(ctx: Ctx) -> AsyncGenerator[None]:
    async with sealed_with_one_ballot(ctx):
        await _edit_one_row(
            ctx,
            update(Decision)
            .where(Decision.motion_id == ctx.motion_id)
            .values(signature=bytes(65).hex()),
        )
        yield


@asynccontextmanager
async def sealed_with_a_deleted_ballot(ctx: Ctx) -> AsyncGenerator[None]:
    async with sealed_with_one_ballot(ctx):
        await _edit_one_row(
            ctx,
            delete(BallotEvent).where(
                BallotEvent.motion_id == ctx.motion_id,
                BallotEvent.unit_id == _SHARED_UNIT,
            ),
        )
        yield


@asynccontextmanager
async def cancelled_after_insufficient_funds(ctx: Ctx) -> AsyncGenerator[None]:
    async with anchoring_after_insufficient_funds(ctx):
        await _cancel(ctx)
        yield


@asynccontextmanager
async def opened_without_a_commitment(ctx: Ctx) -> AsyncGenerator[None]:
    async with opened(ctx):
        await _edit_one_row(
            ctx,
            delete(RosterCommitment).where(RosterCommitment.motion_id == ctx.motion_id),
        )
        yield


@asynccontextmanager
async def opened_with_another_signature(ctx: Ctx) -> AsyncGenerator[None]:
    async with opened(ctx):
        await _edit_one_row(
            ctx,
            update(RosterCommitment)
            .where(RosterCommitment.motion_id == ctx.motion_id)
            .values(signature=bytes(65).hex()),
        )
        yield


@asynccontextmanager
async def anchoring_with_a_root_on_chain(ctx: Ctx) -> AsyncGenerator[None]:
    async with anchoring_after_insufficient_funds(ctx), another_root_on_chain(ctx):
        yield


@asynccontextmanager
async def anchoring_with_an_unreadable_chain(ctx: Ctx) -> AsyncGenerator[None]:
    async with anchoring_after_insufficient_funds(ctx):
        ctx.monkeypatch.setitem(app.dependency_overrides, get_contract, DeadContract)
        yield


@asynccontextmanager
async def sealing_after_a_failed_broadcast(ctx: Ctx) -> AsyncGenerator[None]:
    async with opened_with_a_failing_broadcast(ctx):
        response = await ctx.client.post(
            f"/motions/{ctx.motion_id}/seal", headers=auth_headers(Auth.SERVICE)
        )
        assert response.status_code == status.HTTP_503_SERVICE_UNAVAILABLE
        assert (
            response.json()["detail"]
            == "anchoring did not complete, motion is in 'sealing'"
        )
        yield


@asynccontextmanager
async def ballot_weight_edited_after_cast(ctx: Ctx) -> AsyncGenerator[None]:
    async with co_owner_voted_yes(ctx):
        await _edit_one_row(
            ctx,
            update(BallotEvent)
            .where(BallotEvent.motion_id == ctx.motion_id)
            .values(weight=Decimal("2.0000")),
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
    "sealed": sealed,
    "opened_with_a_reverting_anchor": opened_with_a_reverting_anchor,
    "opened_with_a_drained_wallet": opened_with_a_drained_wallet,
    "opened_with_a_failing_broadcast": opened_with_a_failing_broadcast,
    "roster_edited_after_open": roster_edited_after_open,
    "co_owner_weights_disagree": co_owner_weights_disagree,
    "another_decision_on_chain": another_decision_on_chain,
    "decision_row_with_another_digest": decision_row_with_another_digest,
    "roster_anchor_unreadable": roster_anchor_unreadable,
    "roster_commitment_not_on_chain": roster_commitment_not_on_chain,
    "co_owner_voted_yes": co_owner_voted_yes,
    "co_owner_voted_no": co_owner_voted_no,
    "co_owner_withdrew": co_owner_withdrew,
    "sealed_with_one_ballot": sealed_with_one_ballot,
    "sealed_with_one_no": sealed_with_one_no,
    "sealed_after_a_withdrawal": sealed_after_a_withdrawal,
    "sealed_without_a_decision": sealed_without_a_decision,
    "sealed_with_another_sealed_root": sealed_with_another_sealed_root,
    "sealed_with_an_empty_roster_root": sealed_with_an_empty_roster_root,
    "sealed_with_another_signature": sealed_with_another_signature,
    "cancelled_after_insufficient_funds": cancelled_after_insufficient_funds,
    "opened_without_a_commitment": opened_without_a_commitment,
    "opened_with_another_signature": opened_with_another_signature,
    "anchoring_with_a_root_on_chain": anchoring_with_a_root_on_chain,
    "anchoring_with_an_unreadable_chain": anchoring_with_an_unreadable_chain,
    "sealing_after_a_failed_broadcast": sealing_after_a_failed_broadcast,
    "sealed_with_a_deleted_ballot": sealed_with_a_deleted_ballot,
    "ballot_weight_edited_after_cast": ballot_weight_edited_after_cast,
}
