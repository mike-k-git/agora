import logging
import secrets
import uuid
from datetime import UTC, datetime
from typing import cast

from fastapi import APIRouter, Depends, HTTPException, Response, status
from sqlalchemy import select
from sqlalchemy.dialects.postgresql import insert as pg_insert
from sqlalchemy.exc import IntegrityError

from app import chain
from app.config import JWT_LEEWAY, settings
from app.deps import (
    CHALLENGE_INVALID_TOKEN,
    ContractDep,
    CurrentUserDep,
    MotionDep,
    NonceLockDep,
    SessionDep,
    W3Dep,
    current_service,
)
from app.lifecycle import anchor_and_record
from app.merkle import (
    ballot_leaf,
    canonical_weight,
    commitment,
    inclusion_path,
    merkle_root,
    roster_leaf,
)
from app.models import (
    BallotEvent,
    Choice,
    Decision,
    ErasedSubject,
    Motion,
    MotionStatus,
    RosterCommitment,
    RosterEntry,
)
from app.outcome import collapse, decide, quorum, tally
from app.queries import (
    get_live_ballots,
    get_voter_entry,
    latest_ballot,
    leaf_of,
    lock_motion,
)
from app.schemas import (
    BallotCreate,
    BallotReceipt,
    MotionOpen,
    MotionState,
    Receipt,
    RosterEntryRead,
    RosterResponse,
    SignedRoot,
    TallyResponse,
    TxHash,
)
from app.signing import sign
from app.verify import verify_root

logger = logging.getLogger(__name__)

router = APIRouter(prefix="/motions", tags=["motions"])


@router.post("/open", response_model=TxHash, dependencies=[Depends(current_service)])
async def open_motion(
    body: MotionOpen,
    session: SessionDep,
    w3: W3Dep,
    contract: ContractDep,
    nonce_lock: NonceLockDep,
):
    if not body.roster:
        raise HTTPException(
            status.HTTP_422_UNPROCESSABLE_CONTENT, detail="empty roster"
        )

    try:
        _ = collapse((e.unit_id, e.weight) for e in body.roster)
    except ValueError as exc:
        raise HTTPException(
            status.HTTP_422_UNPROCESSABLE_CONTENT, detail="weight mismatch"
        ) from exc

    _ = await session.execute(
        pg_insert(Motion)
        .values(
            id=body.id,
            threshold=body.threshold,
            quorum_basis=body.quorum_basis,
            quorum_threshold=body.quorum_threshold,
        )
        .on_conflict_do_nothing(index_elements=["id"])
    )

    motion = await lock_motion(body.id, session)

    if (
        motion.threshold != body.threshold
        or motion.quorum_basis != body.quorum_basis
        or motion.quorum_threshold != body.quorum_threshold
    ):
        raise HTTPException(
            status.HTTP_409_CONFLICT,
            detail="motion exists with different parameters",
        )
    roster_entries = (
        await session.scalars(
            select(RosterEntry).where(RosterEntry.motion_id == body.id)
        )
    ).all()

    is_new = not roster_entries

    tombstoned = set(
        (
            await session.scalars(
                select(ErasedSubject.subject_id).where(
                    ErasedSubject.subject_id.in_([e.user_id for e in body.roster])
                )
            )
        ).all()
    )

    if not is_new:
        raced = {e.user_id for e in roster_entries if e.user_id in tombstoned}

        if raced:
            logger.warning(
                "motion %s carries %d erased subjects in roster_entry.user_id",
                motion.id,
                len(raced),
            )

        old_roster = {
            (
                None if e.user_id in tombstoned else e.user_id,
                e.unit_id,
                canonical_weight(e.weight),
            )
            for e in roster_entries
        }
        new_roster = {
            (
                None if e.user_id in tombstoned else e.user_id,
                e.unit_id,
                canonical_weight(e.weight),
            )
            for e in body.roster
        }

        if old_roster != new_roster:
            raise HTTPException(
                status.HTTP_409_CONFLICT, detail="motion exists with different roster"
            )

    roster_commitment = await session.scalar(
        select(RosterCommitment).where(RosterCommitment.motion_id == body.id)
    )

    if roster_commitment:
        return {"tx_hash": roster_commitment.anchored_tx}

    if is_new:
        if tombstoned:
            logger.warning(
                "open command for motion %s named %d tombstoned subjects",
                motion.id,
                len(tombstoned),
            )

        for entry in body.roster:
            roster_entry = RosterEntry(
                motion_id=motion.id,
                user_id=None if entry.user_id in tombstoned else entry.user_id,
                unit_id=entry.unit_id,
                weight=entry.weight,
            )
            session.add(roster_entry)
    try:
        await session.commit()
    except IntegrityError as exc:
        await session.rollback()
        raise HTTPException(
            status.HTTP_422_UNPROCESSABLE_CONTENT, detail="duplicate user in roster"
        ) from exc

    roster_entries = (
        await session.scalars(
            select(RosterEntry).where(RosterEntry.motion_id == body.id)
        )
    ).all()
    units = collapse((e.unit_id, e.weight) for e in roster_entries).items()

    leaves = [roster_leaf(body.id, unit_id, weight) for unit_id, weight in units]

    root = merkle_root(leaves)

    sig = sign(root, settings.anchor_wallet_private_key)

    # release the read snapshot before the RPC
    await session.commit()

    async def load_proof() -> tuple[str, str] | None:
        proof = await session.scalar(
            select(RosterCommitment).where(RosterCommitment.motion_id == body.id)
        )
        return None if proof is None else (proof.merkle_root, proof.anchored_tx)

    return {
        "tx_hash": await anchor_and_record(
            session=session,
            w3=w3,
            contract=contract,
            motion=motion,
            kind=chain.Kind.ROSTER_ROOT,
            root=root,
            terminal_status=MotionStatus.open,
            build_proof=lambda tx: RosterCommitment(
                motion_id=body.id,
                merkle_root=root.hex(),
                signature=sig.hex(),
                anchored_tx=tx,
            ),
            load_proof=load_proof,
            nonce_lock=nonce_lock,
        )
    }


# Users vote while a motion is open; a vote can be changed any number of times.


@router.post(
    "/{motion_id}/ballots",
    response_model=BallotReceipt,
    status_code=status.HTTP_201_CREATED,
)
async def cast_ballot(
    motion_id: uuid.UUID,
    body: BallotCreate,
    session: SessionDep,
    response: Response,
    current_user: CurrentUserDep,
    motion: MotionDep,
) -> BallotReceipt:

    entry = await get_voter_entry(
        motion_id=motion_id, user_id=current_user.user_id, session=session
    )

    motion = await lock_motion(motion_id=motion.id, session=session)

    if current_user.exp + JWT_LEEWAY < datetime.now(tz=UTC):
        raise HTTPException(
            status.HTTP_401_UNAUTHORIZED,
            detail="invalid_token",
            headers={"WWW-Authenticate": CHALLENGE_INVALID_TOKEN},
        )

    if motion.motion_status != MotionStatus.open:
        raise HTTPException(status.HTTP_409_CONFLICT, detail="motion is not open")

    choice = Choice(body.choice.value)
    latest = await latest_ballot(
        motion_id=motion.id, unit_id=entry.unit_id, session=session
    )

    if latest and latest.choice == choice:
        response.status_code = status.HTTP_200_OK
        return BallotReceipt.model_validate(latest)

    salt = secrets.token_bytes(32)
    weight = entry.weight
    c = commitment(entry.unit_id, salt)
    leaf = ballot_leaf(motion.id, c, choice, weight)
    ballot_event = BallotEvent(
        motion_id=motion.id,
        unit_id=entry.unit_id,
        user_id=current_user.user_id,
        choice=choice,
        weight=weight,
        salt=salt.hex(),
        leaf_hash=leaf.hex(),
    )
    session.add(ballot_event)
    await session.commit()
    await session.refresh(ballot_event)
    return BallotReceipt.model_validate(ballot_event)


# Withdrawing removes the unit from the live ballot set entirely.
# It no longer counts toward quorum or the tally.


@router.delete("/{motion_id}/ballots", status_code=status.HTTP_204_NO_CONTENT)
async def withdraw(
    motion_id: uuid.UUID,
    session: SessionDep,
    current_user: CurrentUserDep,
    motion: MotionDep,
):
    entry = await get_voter_entry(
        motion_id=motion_id, user_id=current_user.user_id, session=session
    )

    motion = await lock_motion(motion_id=motion.id, session=session)

    if current_user.exp + JWT_LEEWAY < datetime.now(tz=UTC):
        raise HTTPException(
            status.HTTP_401_UNAUTHORIZED,
            detail="invalid_token",
            headers={"WWW-Authenticate": CHALLENGE_INVALID_TOKEN},
        )

    if motion.motion_status != MotionStatus.open:
        raise HTTPException(status.HTTP_409_CONFLICT, detail="motion is not open")

    latest = await latest_ballot(
        motion_id=motion.id, unit_id=entry.unit_id, session=session
    )

    if latest is None or latest.choice == Choice.withdrawn:
        return

    salt = secrets.token_bytes(32)
    weight = entry.weight
    c = commitment(entry.unit_id, salt)
    leaf = ballot_leaf(motion.id, c, Choice.withdrawn, weight)
    ballot_event = BallotEvent(
        motion_id=motion.id,
        unit_id=entry.unit_id,
        user_id=current_user.user_id,
        choice=Choice.withdrawn,
        weight=weight,
        salt=salt.hex(),
        leaf_hash=leaf.hex(),
    )
    session.add(ballot_event)
    await session.commit()
    return


# Voting closes once a motion is sealed; an admin triggers sealing manually.


@router.post(
    "/{motion_id}/seal", response_model=TxHash, dependencies=[Depends(current_service)]
)
async def seal(
    motion_id: uuid.UUID,
    session: SessionDep,
    w3: W3Dep,
    contract: ContractDep,
    motion: MotionDep,
    nonce_lock: NonceLockDep,
):
    motion = await lock_motion(motion_id=motion_id, session=session)

    if motion.motion_status == MotionStatus.sealed:
        decision = await session.scalar(
            select(Decision).where(Decision.motion_id == motion.id)
        )
        if decision is None:
            raise HTTPException(
                status.HTTP_500_INTERNAL_SERVER_ERROR,
                detail="decision does not exist for sealed motion",
            )

        return {"tx_hash": decision.anchored_tx}

    if motion.motion_status not in (MotionStatus.open, MotionStatus.sealing):
        raise HTTPException(status.HTTP_409_CONFLICT, detail="motion is not open")

    roster_commitment = await session.scalar(
        select(RosterCommitment).where(RosterCommitment.motion_id == motion.id)
    )

    try:
        roster_anchor = await chain.read_roster_anchor(contract, motion_id)
    except chain.ChainUnavailableError as exc:
        raise HTTPException(
            status.HTTP_503_SERVICE_UNAVAILABLE, detail="chain_unavailable"
        ) from exc

    # on-chain check with 409 first, motion is not opened
    # db check with 500 second, data is tampered
    # db check with 500 third, local and on-chain anchors disagree
    if roster_anchor == bytes(32):
        raise HTTPException(status.HTTP_409_CONFLICT, detail="no_roster_commitment")

    if roster_commitment is None:
        raise HTTPException(
            status.HTTP_500_INTERNAL_SERVER_ERROR, detail="no_roster_row"
        )

    if bytes.fromhex(roster_commitment.merkle_root) != roster_anchor:
        raise HTTPException(
            status.HTTP_500_INTERNAL_SERVER_ERROR,
            detail="stored_anchor_disagrees",
        )

    roster_entries = (
        await session.scalars(
            select(RosterEntry).where(RosterEntry.motion_id == motion.id)
        )
    ).all()

    try:
        collapsed_units = collapse((e.unit_id, e.weight) for e in roster_entries)
    except ValueError as exc:
        raise HTTPException(
            status.HTTP_409_CONFLICT, detail="roster_weights_disagree"
        ) from exc

    roster_leaves = [
        roster_leaf(motion.id, unit_id, weight)
        for unit_id, weight in collapsed_units.items()
    ]
    if not verify_root(roster_leaves, roster_anchor.hex()):
        raise HTTPException(
            status.HTTP_409_CONFLICT,
            detail="roster_diverged_from_anchor",
        )

    motion.motion_status = MotionStatus.sealing

    # get_live_ballots runs after the lock is released. It is safe because
    # the real boundary is the status transition, not the read. Any cast that
    # acquires the lock afterwards re-reads `sealing` and is refused.
    await session.commit()
    live_ballots = await get_live_ballots(motion.id, session)
    leaves = [leaf_of(ballot) for ballot in live_ballots]
    root = merkle_root(leaves)
    yes, no = tally(live_ballots)

    quorum_met = quorum(
        live_ballots, collapsed_units, motion.quorum_basis, motion.quorum_threshold
    )
    outcome = decide(yes, no, quorum_met, motion.threshold)

    sig = sign(root, settings.anchor_wallet_private_key)

    # release the read snapshot before the RPC
    await session.commit()

    async def load_proof() -> tuple[str, str] | None:
        proof = await session.scalar(
            select(Decision).where(Decision.motion_id == motion_id)
        )
        return None if proof is None else (proof.sealed_root, proof.anchored_tx)

    return {
        "tx_hash": await anchor_and_record(
            session=session,
            w3=w3,
            contract=contract,
            motion=motion,
            kind=chain.Kind.SEALED_ROOT,
            root=root,
            terminal_status=MotionStatus.sealed,
            build_proof=lambda tx: Decision(
                motion_id=motion_id,
                roster_commitment_id=roster_commitment.id,
                outcome=outcome,
                tally_yes=yes,
                tally_no=no,
                quorum_met=quorum_met,
                sealed_root=root.hex(),
                anchored_tx=tx,
                sealed_at=datetime.now(UTC),
                signature=sig.hex(),
            ),
            load_proof=load_proof,
            nonce_lock=nonce_lock,
        )
    }


# Per-voter receipt: contains choice, weight, salt, and the path to the root.


@router.get("/{motion_id}/receipt/{unit_id}", dependencies=[Depends(current_service)])
async def receipt(
    motion_id: uuid.UUID,
    unit_id: uuid.UUID,
    session: SessionDep,
    motion: MotionDep,
):
    if motion.motion_status != MotionStatus.sealed:
        raise HTTPException(status.HTTP_409_CONFLICT, detail="motion is not sealed")

    live_ballots = await get_live_ballots(motion_id, session)

    b = next((x for x in live_ballots if x.unit_id == unit_id), None)
    if b is None:
        raise HTTPException(
            status.HTTP_404_NOT_FOUND, detail="unit never voted or withdrew"
        )

    leaves = sorted([leaf_of(ballot) for ballot in live_ballots])

    i, L = leaves.index(leaf_of(b)), len(leaves)

    path = inclusion_path(leaves, i)
    decision = await session.scalar(
        select(Decision).where(Decision.motion_id == motion.id)
    )

    if not decision:
        raise HTTPException(
            status.HTTP_500_INTERNAL_SERVER_ERROR,
            detail="decision does not exist for sealed motion",
        )

    if not verify_root(leaves, decision.sealed_root):
        raise HTTPException(
            status.HTTP_500_INTERNAL_SERVER_ERROR,
            detail="rebuilt and provided root do not match",
        )

    return Receipt(
        motion_id=motion.id,
        unit_id=unit_id,
        choice=b.choice,
        weight=b.weight,
        salt=b.salt,
        leaf_index=i,
        leaf_count=L,
        merkle_path=[x.hex() for x in path],
        signed_root=SignedRoot(root=decision.sealed_root, signature=decision.signature),
    )


# The motion's outcome is publicly available.


@router.get("/{motion_id}/tally", dependencies=[Depends(current_service)])
async def published_tally(
    motion_id: uuid.UUID,
    session: SessionDep,
    motion: MotionDep,
):
    if motion.motion_status != MotionStatus.sealed:
        raise HTTPException(status.HTTP_409_CONFLICT, detail="motion is not sealed")

    decision = await session.scalar(
        select(Decision).where(Decision.motion_id == motion_id)
    )

    if not decision:
        raise HTTPException(
            status.HTTP_500_INTERNAL_SERVER_ERROR,
            detail="decision does not exist for sealed motion",
        )

    return TallyResponse(
        motion_id=motion.id,
        outcome=decision.outcome,
        tally_yes=decision.tally_yes,
        tally_no=decision.tally_no,
        quorum_met=decision.quorum_met,
        sealed_root=decision.sealed_root,
        anchored_tx=decision.anchored_tx,
        sealed_at=decision.sealed_at,
    )


@router.get("/{motion_id}/roster", dependencies=[Depends(current_service)])
async def published_roster(
    motion_id: uuid.UUID,
    session: SessionDep,
    motion: MotionDep,
):
    if motion.motion_status not in (
        MotionStatus.open,
        MotionStatus.sealing,
        MotionStatus.sealed,
    ):
        raise HTTPException(status.HTTP_409_CONFLICT, detail="motion was not opened")

    roster = await session.scalar(
        select(RosterCommitment).where(RosterCommitment.motion_id == motion_id)
    )

    if not roster:
        raise HTTPException(
            status.HTTP_500_INTERNAL_SERVER_ERROR, detail="no commitment for a motion"
        )

    entries = (
        await session.scalars(
            select(RosterEntry)
            .where(RosterEntry.motion_id == motion.id)
            .order_by(RosterEntry.unit_id)
        )
    ).all()

    try:
        collapsed_units = collapse((e.unit_id, e.weight) for e in entries)
    except ValueError as exc:
        raise HTTPException(
            status.HTTP_500_INTERNAL_SERVER_ERROR, detail="roster_weights_disagree"
        ) from exc

    if not verify_root(
        [
            roster_leaf(motion.id, unit_id, weight)
            for unit_id, weight in collapsed_units.items()
        ],
        roster.merkle_root,
    ):
        raise HTTPException(
            status.HTTP_500_INTERNAL_SERVER_ERROR,
            detail="rebuilt and provided root do not match",
        )

    return RosterResponse(
        motion_id=motion.id,
        frozen_at=roster.frozen_at,
        entries=[
            RosterEntryRead(unit_id=unit_id, weight=weight)
            for unit_id, weight in collapsed_units.items()
        ],
    )


@router.get(
    "/{motion_id}", response_model=MotionState, dependencies=[Depends(current_service)]
)
async def motion_state(
    motion_id: uuid.UUID,
    motion: MotionDep,
    session: SessionDep,
    contract: ContractDep,
):
    if motion.motion_status in (MotionStatus.sealing, MotionStatus.sealed):
        anchored_tx = await session.scalar(
            select(Decision.anchored_tx).where(Decision.motion_id == motion_id)
        )
    else:
        anchored_tx = await session.scalar(
            select(RosterCommitment.anchored_tx).where(
                RosterCommitment.motion_id == motion_id
            )
        )

    on_chain = None
    if motion.motion_status in (MotionStatus.anchoring, MotionStatus.sealing):
        kind = (
            chain.Kind.ROSTER_ROOT
            if motion.motion_status is MotionStatus.anchoring
            else chain.Kind.SEALED_ROOT
        )
        try:
            root = cast(
                bytes,
                await contract.functions.commitments(
                    chain.to_subject_id(motion_id), kind
                ).call(),
            )
        except Exception:
            logger.warning("chain read failed for motion %s", motion_id, exc_info=True)
        else:
            on_chain = root != b"\x00" * 32

    return MotionState(
        motion_id=motion_id,
        motion_status=motion.motion_status,
        anchored_tx=anchored_tx,
        on_chain=on_chain,
    )
