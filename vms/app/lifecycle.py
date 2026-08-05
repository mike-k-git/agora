from typing import Awaitable, Callable

from fastapi import HTTPException, status
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession
from web3 import AsyncWeb3
from web3.contract import AsyncContract

from app import chain
from app.config import settings
from app.db import Base
from app.models import Motion, MotionStatus


async def anchor_and_record(
    *,
    session: AsyncSession,
    w3: AsyncWeb3,
    contract: AsyncContract,
    motion: Motion,
    kind: chain.Kind,
    root: bytes,
    terminal_status: MotionStatus,
    build_proof: Callable[[str], Base],
    load_proof: Callable[[], Awaitable[tuple[str, str] | None]],
) -> str:

    async def look_at_chain() -> str | None:
        existing = await contract.functions.commitments(
            chain.to_subject_id(motion.id), kind
        ).call()
        if existing == bytes(32):
            return None
        if existing != root:
            raise HTTPException(
                status.HTTP_409_CONFLICT,
                "local root does not match on chain root",
            )
        logs = await contract.events.Committed().get_logs(
            from_block=0, argument_filters={"subjectId": chain.to_subject_id(motion.id)}
        )

        anchored = [log for log in logs if log["args"]["kind"] == kind]
        if not anchored:
            raise HTTPException(
                status.HTTP_500_INTERNAL_SERVER_ERROR,
                "root matches on chain but no Committed log found",
            )

        return anchored[-1]["transactionHash"].hex()

    tx = await look_at_chain()
    if tx is None:
        try:
            receipt = await chain.commit(
                w3, contract, motion.id, kind, root, settings.anchor_wallet_private_key
            )
            tx = receipt["transactionHash"].hex()
        except Exception as exc:
            tx = await look_at_chain()
            if tx is None:
                raise HTTPException(
                    status.HTTP_500_INTERNAL_SERVER_ERROR,
                    "anchoring failed and nothing is on chain",
                ) from exc

    session.add(build_proof(tx))
    motion.motion_status = terminal_status
    try:
        await session.commit()
    except IntegrityError as exc:
        await session.rollback()
        existing = await load_proof()
        if existing is None:
            raise HTTPException(
                status.HTTP_500_INTERNAL_SERVER_ERROR,
                "proof row conflict but no row found",
            ) from exc
        r, t = existing
        if r != root.hex():
            raise HTTPException(
                status.HTTP_409_CONFLICT,
                "motion already has a proof row with a different root",
            ) from exc
        tx = t

    return tx
