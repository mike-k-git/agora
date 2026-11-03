import logging
from collections.abc import Awaitable
from typing import Callable

from fastapi import HTTPException, status
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from app import chain as chain_mod
from app.base import Base
from app.config import settings
from app.models import Motion, MotionStatus
from app.queries import lock_motion

logger = logging.getLogger(__name__)
TERMINAL = {
    chain_mod.Kind.ROSTER_ROOT: MotionStatus.open,
    chain_mod.Kind.SEALED_ROOT: MotionStatus.sealed,
}


async def anchor_and_record(
    *,
    session: AsyncSession,
    chain: chain_mod.Chain,
    motion: Motion,
    kind: chain_mod.Kind,
    commitment: bytes,
    build_proof: Callable[[str], Base],
    load_proof: Callable[[], Awaitable[tuple[str, str] | None]],
    broadcast: bool = True,
) -> str:

    motion_id = motion.id

    async def look_at_chain() -> str | None:
        head, existing = await chain.slot(motion_id, kind)
        if existing == bytes(32):
            return None
        if existing != commitment:
            logger.error(
                "local commitment does not match on-chain commitment for motion %s",
                motion_id,
            )
            raise HTTPException(
                status.HTTP_409_CONFLICT,
                "local commitment does not match on-chain commitment",
            )
        tx = await chain.anchor_tx(motion_id, kind, head)
        if tx is None:
            logger.error(
                "local commitment matches on-chain commitment but no Committed "
                + "log found for motion %s, ANCHOR_DEPLOY_BLOCK: %d",
                motion_id,
                settings.anchor_deploy_block,
            )
            raise HTTPException(
                status.HTTP_500_INTERNAL_SERVER_ERROR,
                "local commitment matches on-chain commitment "
                + "but no Committed log found",
            )
        return tx

    tx = await look_at_chain()
    if tx is None and not broadcast:
        raise HTTPException(status.HTTP_409_CONFLICT, detail="motion is cancelled")
    if tx is None:
        try:
            tx = await chain.commit(motion_id, kind, commitment)
        except Exception as exc:
            logger.exception("anchoring failed for motion %s", motion_id)
            tx = await look_at_chain()
            if tx is None:
                if isinstance(exc, chain_mod.WrongChainError):
                    raise
                if isinstance(exc, chain_mod.AnchorRevertedError):
                    logger.error(
                        "anchor transaction reverted for motion %s",
                        motion_id,
                    )
                    raise HTTPException(
                        status.HTTP_500_INTERNAL_SERVER_ERROR,
                        detail="anchor transaction reverted",
                    ) from exc
                if isinstance(exc, chain_mod.InsufficientFundsError):
                    logger.critical(
                        "anchor wallet has insufficient funds, motion %s is in '%s'",
                        motion_id,
                        motion.motion_status.value,
                    )
                    raise HTTPException(
                        status.HTTP_503_SERVICE_UNAVAILABLE,
                        detail="anchor wallet has insufficient funds, motion is "
                        + f"in '{motion.motion_status.value}'",
                    ) from exc
                logger.error(
                    "anchoring did not complete, motion %s is in '%s'",
                    motion_id,
                    motion.motion_status.value,
                )
                raise HTTPException(
                    status.HTTP_503_SERVICE_UNAVAILABLE,
                    detail="anchoring did not complete, motion is "
                    + f"in '{motion.motion_status.value}'",
                ) from exc
            logger.warning(
                "adopted on-chain anchor for motion %s, tx %s", motion_id, tx
            )

    if not await chain.is_final(motion_id, kind, commitment):
        raise HTTPException(
            status.HTTP_503_SERVICE_UNAVAILABLE,
            f"anchoring did not complete, motion is in '{motion.motion_status.value}'",
        )

    motion = await lock_motion(motion_id, session)
    cancelled = motion.motion_status is MotionStatus.cancelled
    session.add(build_proof(tx))
    if not cancelled:
        motion.motion_status = TERMINAL[kind]

    try:
        await session.commit()
    except IntegrityError as exc:
        await session.rollback()
        existing = await load_proof()
        if existing is None:
            logger.exception(
                "proof row conflict but no row found for motion %s", motion_id
            )
            raise HTTPException(
                status.HTTP_500_INTERNAL_SERVER_ERROR,
                "proof row conflict but no row found",
            ) from exc
        r, t = existing
        if r != commitment.hex():
            logger.error(
                "motion %s already has a proof row with a different commitment",
                motion_id,
                exc_info=True,
            )
            raise HTTPException(
                status.HTTP_409_CONFLICT,
                "motion already has a proof row with a different commitment",
            ) from exc
        tx = t

    if cancelled:
        raise HTTPException(
            status.HTTP_409_CONFLICT, detail="motion was cancelled during anchoring"
        )

    return tx
