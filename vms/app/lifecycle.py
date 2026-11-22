import logging
from dataclasses import dataclass
from typing import Callable, NoReturn

from sqlalchemy import select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from app import chain as chain_mod
from app.config import settings
from app.models import Decision, Motion, MotionStatus, RosterCommitment
from app.queries import lock_motion

logger = logging.getLogger(__name__)
TERMINAL = {
    chain_mod.Kind.ROSTER_ROOT: MotionStatus.open,
    chain_mod.Kind.SEALED_ROOT: MotionStatus.sealed,
}


class AnchorError(Exception): ...


class CommitmentMismatch(AnchorError): ...


class LogMissing(AnchorError): ...


class NotAnchored(AnchorError): ...


class Reverted(AnchorError): ...


class WrongChain(AnchorError): ...


@dataclass
class InsufficientFunds(AnchorError):
    status: MotionStatus


@dataclass
class Incomplete(AnchorError):
    status: MotionStatus


class ChainUnavailable(AnchorError): ...


class ProofRowMissing(AnchorError): ...


class ProofRowMismatch(AnchorError): ...


class CancelledDuringAnchoring(AnchorError): ...


ProofRow = RosterCommitment | Decision


async def anchor_and_record(
    *,
    session: AsyncSession,
    chain: chain_mod.Chain,
    motion: Motion,
    kind: chain_mod.Kind,
    commitment: bytes,
    build_proof: Callable[[str], ProofRow],
    broadcast: bool = True,
) -> str:
    motion_id = motion.id

    def unavailable(exc: Exception) -> NoReturn:
        logger.error(
            "chain unavailable during anchoring, motion %s is in '%s': %s",
            motion_id,
            motion.motion_status.value,
            chain_mod.failure_category(exc),
        )
        raise ChainUnavailable from exc

    async def look_at_chain() -> str | None:
        try:
            head, existing = await chain.slot(motion_id, kind)
            if existing == bytes(32):
                return None
            if existing != commitment:
                logger.error(
                    "local commitment does not match on-chain commitment for motion %s",
                    motion_id,
                )
                raise CommitmentMismatch
            tx = await chain.anchor_tx(motion_id, kind, head)
        except chain_mod.ChainUnavailableError as exc:
            unavailable(exc)
        if tx is None:
            logger.error(
                "local commitment matches on-chain commitment but no Committed "
                + "log found for motion %s, ANCHOR_DEPLOY_BLOCK: %d",
                motion_id,
                settings.anchor_deploy_block,
            )
            raise LogMissing
        return tx

    tx = await look_at_chain()
    if tx is None and not broadcast:
        raise NotAnchored
    if tx is None:
        try:
            tx = await chain.commit(motion_id, kind, commitment)
        except Exception as exc:
            logger.error(
                "anchoring failed for motion %s: %s",
                motion_id,
                chain_mod.failure_category(exc),
            )
            tx = await look_at_chain()
            if tx is None:
                match exc:
                    case chain_mod.WrongChainError():
                        raise WrongChain from exc
                    case chain_mod.AnchorRevertedError():
                        logger.error(
                            "anchor transaction reverted for motion %s",
                            motion_id,
                        )
                        raise Reverted from exc
                    case chain_mod.InsufficientFundsError():
                        logger.critical(
                            "anchor wallet has insufficient funds, motion %s is "
                            + "in '%s'",
                            motion_id,
                            motion.motion_status.value,
                        )
                        raise InsufficientFunds(motion.motion_status) from exc
                    case _:
                        logger.error(
                            "anchoring did not complete, motion %s is in '%s'",
                            motion_id,
                            motion.motion_status.value,
                        )
                        raise Incomplete(motion.motion_status) from exc
            logger.warning(
                "adopted on-chain anchor for motion %s, tx %s", motion_id, tx
            )

    try:
        final = await chain.is_final(motion_id, kind, commitment)
    except chain_mod.ChainUnavailableError as exc:
        unavailable(exc)

    if not final:
        raise Incomplete(motion.motion_status)

    motion = await lock_motion(motion_id, session)
    cancelled = motion.motion_status is MotionStatus.cancelled
    proof = build_proof(tx)
    key = proof.commitment_key()
    session.add(proof)
    if not cancelled:
        motion.motion_status = TERMINAL[kind]

    try:
        await session.commit()
    except IntegrityError as exc:
        await session.rollback()
        model = type(proof)
        stored = await session.scalar(select(model).where(model.motion_id == motion_id))
        if stored is None:
            logger.exception(
                "proof row conflict but no row found for motion %s", motion_id
            )
            raise ProofRowMissing from exc
        if stored.commitment_key() != key:
            logger.error(
                "motion %s already has a proof row with a different commitment",
                motion_id,
                exc_info=True,
            )
            raise ProofRowMismatch from exc
        tx = stored.anchored_tx

    if cancelled:
        raise CancelledDuringAnchoring

    return tx
