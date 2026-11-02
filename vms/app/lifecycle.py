import asyncio
import logging
from collections.abc import Awaitable
from typing import Callable, cast

from fastapi import HTTPException, status
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession
from web3 import AsyncWeb3
from web3.contract import AsyncContract
from web3.exceptions import Web3RPCError
from web3.providers import AsyncHTTPProvider

from app import chain
from app.base import Base
from app.config import settings
from app.models import Motion, MotionStatus
from app.queries import lock_motion

logger = logging.getLogger(__name__)


async def anchor_and_record(
    *,
    session: AsyncSession,
    w3: AsyncWeb3[AsyncHTTPProvider],
    contract: AsyncContract,
    motion: Motion,
    kind: chain.Kind,
    commitment: bytes,
    terminal_status: MotionStatus,
    build_proof: Callable[[str], Base],
    load_proof: Callable[[], Awaitable[tuple[str, str] | None]],
    nonce_lock: asyncio.Lock,
    broadcast: bool = True,
) -> str:

    motion_id = motion.id

    async def look_at_chain() -> str | None:
        try:
            head = await w3.eth.get_block_number()
            existing = cast(
                bytes,
                await contract.functions.commitments(
                    chain.to_subject_id(motion_id), kind
                ).call(block_identifier=head),
            )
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
            block = await chain.first_block_with(
                w3, contract, motion_id, kind, settings.anchor_deploy_block, head
            )
            logs = await chain.committed_logs(
                contract, motion_id, from_block=block, to_block=block
            )
        except (*chain.RPC_FAILURES, Web3RPCError) as exc:
            raise chain.ChainUnavailableError("anchor read failed") from exc

        anchored = [log for log in logs if log["args"]["kind"] == kind]
        if not anchored:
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

        return anchored[-1]["transactionHash"].hex()

    tx = await look_at_chain()
    if tx is None and not broadcast:
        raise HTTPException(status.HTTP_409_CONFLICT, detail="motion is cancelled")
    if tx is None:
        try:
            receipt = await chain.commit(
                w3,
                contract,
                motion_id,
                kind,
                commitment,
                settings.anchor_wallet_private_key,
                settings.chain_id,
                nonce_lock=nonce_lock,
            )
            tx = receipt["transactionHash"].hex()
        except Exception as exc:
            logger.exception("anchoring failed for motion %s", motion_id)
            tx = await look_at_chain()
            if tx is None:
                if isinstance(exc, chain.WrongChainError):
                    raise
                if isinstance(exc, chain.AnchorRevertedError):
                    logger.error(
                        "anchor transaction reverted for motion %s",
                        motion_id,
                    )
                    raise HTTPException(
                        status.HTTP_500_INTERNAL_SERVER_ERROR,
                        detail="anchor transaction reverted",
                    ) from exc
                if isinstance(exc, chain.InsufficientFundsError):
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

    if (
        settings.chain_id not in chain.CHAINS_WITHOUT_FINALITY
        and not await chain.wait_until_final(contract, motion_id, kind, commitment)
    ):
        raise HTTPException(
            status.HTTP_503_SERVICE_UNAVAILABLE,
            f"anchoring did not complete, motion is in '{motion.motion_status.value}'",
        )

    motion = await lock_motion(motion_id, session)
    cancelled = motion.motion_status is MotionStatus.cancelled
    session.add(build_proof(tx))
    if not cancelled:
        motion.motion_status = terminal_status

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
