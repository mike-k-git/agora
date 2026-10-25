import asyncio
import logging
import secrets
import uuid
from collections import Counter
from collections.abc import Sequence
from datetime import UTC, datetime
from decimal import Decimal
from typing import cast

from fastapi import APIRouter, Depends, HTTPException, Response, status
from sqlalchemy import select, update
from sqlalchemy.dialects.postgresql import insert as pg_insert

from app import chain
from app.config import ANCHOR_READ_TIMEOUT_SECONDS, JWT_LEEWAY, settings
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
    policy_leaf,
    roster_leaf,
)
from app.models import (
    BallotEvent,
    Choice,
    Decision,
    Motion,
    MotionStatus,
    QuorumBasis,
    RosterCommitment,
    RosterEntry,
)
from app.outcome import collapse, decide, quorum, tally
from app.queries import (
    get_live_ballots,
    get_voter_entries,
    latest_ballot,
    leaf_of,
    lock_motion,
    lock_tombstones,
    tombstoned_subjects,
    verify_seal,
)
from app.schemas import (
    BallotCreate,
    BallotReceipt,
    MotionOpen,
    MotionState,
    Receipt,
    RosterEntryRead,
    RosterResponse,
    SignedDecision,
    TallyResponse,
    TxHash,
)
from app.signing import PREIMAGE_VERSION, decision_digest, roster_digest, sign
from app.verify import verify_root, verify_signature

logger = logging.getLogger(__name__)

router = APIRouter(prefix="/motions", tags=["motions"])


def _build_root_and_signature(
    entries: Sequence[RosterEntry],
    motion_id: uuid.UUID,
    threshold: Decimal,
    quorum_basis: QuorumBasis,
    quorum_threshold: Decimal,
) -> tuple[bytes, bytes]:

    try:
        units = collapse((e.unit_id, e.weight) for e in entries).items()
    except ValueError as exc:
        raise HTTPException(
            status.HTTP_500_INTERNAL_SERVER_ERROR, detail="roster_weights_disagree"
        ) from exc

    leaves = [roster_leaf(motion_id, unit_id, weight) for unit_id, weight in units] + [
        policy_leaf(motion_id, threshold, quorum_basis, quorum_threshold)
    ]

    root = merkle_root(leaves)

    roster_digest_primitive = roster_digest(
        motion_id, chain.Kind.ROSTER_ROOT, PREIMAGE_VERSION, root
    )

    sig = sign(roster_digest_primitive, settings.anchor_wallet_private_key)

    if not verify_signature(
        roster_digest_primitive,
        sig,
        chain.writer_address(settings.anchor_wallet_private_key),
    ):
        raise HTTPException(
            status.HTTP_500_INTERNAL_SERVER_ERROR,
            detail="could not verify roster digest signature",
        )

    return root, sig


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

    pairs = [(e.user_id, e.unit_id) for e in body.roster]
    if len(set(pairs)) != len(pairs):
        raise HTTPException(
            status.HTTP_422_UNPROCESSABLE_CONTENT,
            detail="duplicate user-unit in roster",
        )

    try:
        _ = collapse((e.unit_id, e.weight) for e in body.roster)
    except ValueError as exc:
        raise HTTPException(
            status.HTTP_422_UNPROCESSABLE_CONTENT, detail="weight mismatch"
        ) from exc

    await lock_tombstones(session, exclusive=False)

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

    async def load_proof() -> tuple[str, str] | None:
        proof = await session.scalar(
            select(RosterCommitment).where(RosterCommitment.motion_id == body.id)
        )

        return None if proof is None else (proof.merkle_root, proof.anchored_tx)

    if motion.motion_status == MotionStatus.cancelled:
        proof = await session.scalar(
            select(RosterCommitment).where(RosterCommitment.motion_id == motion.id)
        )
        entries = (
            await session.scalars(
                select(RosterEntry).where(RosterEntry.motion_id == motion.id)
            )
        ).all()
        if proof is not None or not entries:
            raise HTTPException(status.HTTP_409_CONFLICT, detail="motion is cancelled")
        root, sig = _build_root_and_signature(
            entries,
            motion.id,
            motion.threshold,
            motion.quorum_basis,
            motion.quorum_threshold,
        )

        await session.commit()

        # anchor_and_record does not broadcast here. It raises 409 when the chain holds
        # no anchor. It also raises 409 after it records the anchor that it finds.
        # An RPC failure raises ChainUnavailableError. This route does not catch it,
        # so the client gets a 500.
        return {
            "tx_hash": await anchor_and_record(
                session=session,
                w3=w3,
                contract=contract,
                motion=motion,
                kind=chain.Kind.ROSTER_ROOT,
                commitment=root,
                terminal_status=MotionStatus.open,
                build_proof=lambda tx: RosterCommitment(
                    motion_id=body.id,
                    merkle_root=root.hex(),
                    preimage_version=PREIMAGE_VERSION,
                    signature=sig.hex(),
                    anchored_tx=tx,
                ),
                load_proof=load_proof,
                nonce_lock=nonce_lock,
                broadcast=False,
            )
        }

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
            select(RosterEntry).where(RosterEntry.motion_id == motion.id)
        )
    ).all()

    is_new = not roster_entries

    tombstoned = await tombstoned_subjects([e.user_id for e in body.roster], session)

    if not is_new:
        raced = {e.user_id for e in roster_entries if e.user_id in tombstoned}

        if raced:
            logger.warning(
                "motion %s carries %d erased subjects in roster_entry.user_id",
                motion.id,
                len(raced),
            )

        old_roster = Counter(
            (
                None if e.user_id in tombstoned else e.user_id,
                e.unit_id,
                canonical_weight(e.weight),
            )
            for e in roster_entries
        )
        new_roster = Counter(
            (
                None if e.user_id in tombstoned else e.user_id,
                e.unit_id,
                canonical_weight(e.weight),
            )
            for e in body.roster
        )

        if old_roster != new_roster:
            raise HTTPException(
                status.HTTP_409_CONFLICT, detail="motion exists with different roster"
            )

    roster_commitment = await session.scalar(
        select(RosterCommitment).where(RosterCommitment.motion_id == motion.id)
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

    motion_id, threshold, quorum_basis, quorum_threshold = (
        motion.id,
        motion.threshold,
        motion.quorum_basis,
        motion.quorum_threshold,
    )

    await session.commit()

    roster_entries = (
        await session.scalars(
            select(RosterEntry).where(RosterEntry.motion_id == motion_id)
        )
    ).all()

    root, sig = _build_root_and_signature(
        roster_entries, motion_id, threshold, quorum_basis, quorum_threshold
    )

    # release the read snapshot before the RPC
    await session.commit()

    try:
        tx = await anchor_and_record(
            session=session,
            w3=w3,
            contract=contract,
            motion=motion,
            kind=chain.Kind.ROSTER_ROOT,
            commitment=root,
            terminal_status=MotionStatus.open,
            build_proof=lambda tx: RosterCommitment(
                motion_id=motion_id,
                merkle_root=root.hex(),
                preimage_version=PREIMAGE_VERSION,
                signature=sig.hex(),
                anchored_tx=tx,
            ),
            load_proof=load_proof,
            nonce_lock=nonce_lock,
        )
    except chain.ChainUnavailableError as exc:
        logger.error(
            "anchoring did not complete, motion %s is in '%s'",
            motion.id,
            motion.motion_status.value,
        )
        raise HTTPException(
            status.HTTP_503_SERVICE_UNAVAILABLE,
            detail="anchoring did not complete, motion is "
            + f"in '{motion.motion_status.value}'",
        ) from exc

    return {"tx_hash": tx}


# A user votes while a motion is open.
# A user may change a vote any number of times.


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

    entries = await get_voter_entries(
        motion_id=motion_id, user_id=current_user.user_id, session=session
    )

    entry = entries.get(body.unit_id)

    if entry is None:
        raise HTTPException(
            status.HTTP_403_FORBIDDEN, detail="voter is not authorized for this unit"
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
        choice=choice,
        weight=weight,
        salt=salt.hex(),
        leaf_hash=leaf.hex(),
    )
    session.add(ballot_event)
    await session.commit()
    await session.refresh(ballot_event)
    return BallotReceipt.model_validate(ballot_event)


# A withdrawal removes the unit from the live ballot set.
# The unit then counts toward neither the quorum nor the tally.


@router.delete("/{motion_id}/ballots/{unit_id}", status_code=status.HTTP_204_NO_CONTENT)
async def withdraw(
    motion_id: uuid.UUID,
    unit_id: uuid.UUID,
    session: SessionDep,
    current_user: CurrentUserDep,
    motion: MotionDep,
):
    entries = await get_voter_entries(
        motion_id=motion_id, user_id=current_user.user_id, session=session
    )

    entry = entries.get(unit_id)

    if entry is None:
        raise HTTPException(
            status.HTTP_403_FORBIDDEN, detail="voter is not authorized for this unit"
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
        choice=Choice.withdrawn,
        weight=weight,
        salt=salt.hex(),
        leaf_hash=leaf.hex(),
    )
    session.add(ballot_event)
    await session.commit()
    return


# Voting closes when a motion is sealed. An admin starts the seal by hand.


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
    try:
        roster_anchor = await asyncio.wait_for(
            chain.read_roster_anchor(contract, motion_id),
            timeout=ANCHOR_READ_TIMEOUT_SECONDS,
        )
    except (chain.ChainUnavailableError, asyncio.TimeoutError) as exc:
        raise HTTPException(
            status.HTTP_503_SERVICE_UNAVAILABLE, detail="chain_unavailable"
        ) from exc

    if motion.motion_status not in (
        MotionStatus.sealed,
        MotionStatus.open,
        MotionStatus.sealing,
    ):
        raise HTTPException(status.HTTP_409_CONFLICT, detail="motion is not open")

    threshold, quorum_basis, quorum_threshold = (
        motion.threshold,
        motion.quorum_basis,
        motion.quorum_threshold,
    )
    roster_commitment_id, collapsed_units = await verify_seal(
        motion_id, threshold, quorum_basis, quorum_threshold, roster_anchor, session
    )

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

    # The ballot read and the weight comparison run under the lock, before the
    # status write. A cast waits for the lock, then reads `sealing` and gets 409.
    live_ballots = await get_live_ballots(motion_id, session)
    if any(collapsed_units.get(b.unit_id) != b.weight for b in live_ballots):
        raise HTTPException(
            status.HTTP_500_INTERNAL_SERVER_ERROR, detail="ballot_weight_disagrees"
        )

    motion.motion_status = MotionStatus.sealing

    await session.commit()
    leaves = [leaf_of(ballot) for ballot in live_ballots]
    root = merkle_root(leaves)
    yes, no = tally(live_ballots)

    quorum_met = quorum(live_ballots, collapsed_units, quorum_basis, quorum_threshold)
    outcome = decide(yes, no, quorum_met, threshold)

    decision_digest_primitive = decision_digest(
        motion_id,
        chain.Kind.SEALED_ROOT,
        PREIMAGE_VERSION,
        roster_anchor,
        root,
        threshold,
        quorum_basis,
        quorum_threshold,
        yes,
        no,
        quorum_met,
        outcome,
    )

    sig = sign(decision_digest_primitive, settings.anchor_wallet_private_key)

    if not verify_signature(
        decision_digest_primitive,
        sig,
        chain.writer_address(settings.anchor_wallet_private_key),
    ):
        raise HTTPException(
            status.HTTP_500_INTERNAL_SERVER_ERROR,
            detail="could not verify decision digest signature",
        )

    # release the read snapshot before the RPC
    await session.commit()

    async def load_proof() -> tuple[str, str] | None:
        proof = await session.scalar(
            select(Decision).where(Decision.motion_id == motion_id)
        )
        if proof is None:
            return None

        stored_decision_digest = decision_digest(
            proof.motion_id,
            chain.Kind.SEALED_ROOT,
            proof.preimage_version,
            roster_anchor,
            bytes.fromhex(proof.sealed_root),
            threshold,
            quorum_basis,
            quorum_threshold,
            proof.tally_yes,
            proof.tally_no,
            proof.quorum_met,
            proof.outcome,
        )
        return (stored_decision_digest.hex(), proof.anchored_tx)

    try:
        tx = await anchor_and_record(
            session=session,
            w3=w3,
            contract=contract,
            motion=motion,
            kind=chain.Kind.SEALED_ROOT,
            commitment=decision_digest_primitive,
            terminal_status=MotionStatus.sealed,
            build_proof=lambda tx: Decision(
                motion_id=motion_id,
                roster_commitment_id=roster_commitment_id,
                outcome=outcome,
                tally_yes=yes,
                tally_no=no,
                quorum_met=quorum_met,
                sealed_root=root.hex(),
                anchored_tx=tx,
                sealed_at=datetime.now(UTC),
                signature=sig.hex(),
                preimage_version=PREIMAGE_VERSION,
            ),
            load_proof=load_proof,
            nonce_lock=nonce_lock,
        )
    except chain.ChainUnavailableError as exc:
        logger.error(
            "anchoring did not complete, motion %s is in '%s'",
            motion_id,
            motion.motion_status.value,
        )
        raise HTTPException(
            status.HTTP_503_SERVICE_UNAVAILABLE, detail="chain_unavailable"
        ) from exc

    return {"tx_hash": tx}


# The receipt of one voter. It carries choice, weight, salt and the path to the root.


@router.get(
    "/{motion_id}/receipt/{unit_id}",
    response_model=Receipt,
    dependencies=[Depends(current_service)],
)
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
        select(Decision).where(Decision.motion_id == motion_id)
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

    roster_root = await session.scalar(
        select(RosterCommitment.merkle_root).where(
            RosterCommitment.id == decision.roster_commitment_id
        )
    )

    if not roster_root:
        raise HTTPException(
            status.HTTP_500_INTERNAL_SERVER_ERROR,
            detail="roster root does not exist for sealed motion",
        )

    decision_digest_primitive = decision_digest(
        motion_id,
        chain.Kind.SEALED_ROOT,
        decision.preimage_version,
        bytes.fromhex(roster_root),
        bytes.fromhex(decision.sealed_root),
        motion.threshold,
        motion.quorum_basis,
        motion.quorum_threshold,
        decision.tally_yes,
        decision.tally_no,
        decision.quorum_met,
        decision.outcome,
    )

    if not verify_signature(
        decision_digest_primitive,
        bytes.fromhex(decision.signature),
        chain.writer_address(settings.anchor_wallet_private_key),
    ):
        raise HTTPException(
            status.HTTP_500_INTERNAL_SERVER_ERROR,
            detail="could not verify decision digest signature",
        )

    return Receipt(
        motion_id=motion_id,
        unit_id=unit_id,
        choice=b.choice,
        weight=b.weight,
        salt=b.salt,
        leaf_index=i,
        leaf_count=L,
        merkle_path=[x.hex() for x in path],
        signed_decision=SignedDecision(
            primitive=decision_digest_primitive.hex(),
            signature=decision.signature,
            preimage_version=decision.preimage_version,
        ),
        sealed_root=decision.sealed_root,
        roster_root=roster_root,
        threshold=motion.threshold,
        quorum_basis=motion.quorum_basis,
        quorum_threshold=motion.quorum_threshold,
        tally_yes=decision.tally_yes,
        tally_no=decision.tally_no,
        quorum_met=decision.quorum_met,
        outcome=decision.outcome,
    )


# The outcome of the motion is public.


@router.get(
    "/{motion_id}/tally",
    response_model=TallyResponse,
    dependencies=[Depends(current_service)],
)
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

    roster_root = await session.scalar(
        select(RosterCommitment.merkle_root).where(
            RosterCommitment.id == decision.roster_commitment_id
        )
    )

    if not roster_root:
        raise HTTPException(
            status.HTTP_500_INTERNAL_SERVER_ERROR,
            detail="roster root does not exist for sealed motion",
        )

    decision_digest_primitive = decision_digest(
        motion_id,
        chain.Kind.SEALED_ROOT,
        decision.preimage_version,
        bytes.fromhex(roster_root),
        bytes.fromhex(decision.sealed_root),
        motion.threshold,
        motion.quorum_basis,
        motion.quorum_threshold,
        decision.tally_yes,
        decision.tally_no,
        decision.quorum_met,
        decision.outcome,
    )

    if not verify_signature(
        decision_digest_primitive,
        bytes.fromhex(decision.signature),
        chain.writer_address(settings.anchor_wallet_private_key),
    ):
        raise HTTPException(
            status.HTTP_500_INTERNAL_SERVER_ERROR,
            detail="could not verify decision digest signature",
        )

    live_ballots = await get_live_ballots(motion_id, session)
    leaves = [leaf_of(ballot) for ballot in live_ballots]

    if not verify_root(leaves, decision.sealed_root):
        raise HTTPException(
            status.HTTP_500_INTERNAL_SERVER_ERROR,
            detail="rebuilt and provided root do not match",
        )

    return TallyResponse(
        motion_id=motion_id,
        outcome=decision.outcome,
        tally_yes=decision.tally_yes,
        tally_no=decision.tally_no,
        quorum_met=decision.quorum_met,
        sealed_root=decision.sealed_root,
        leaf_count=len(leaves),
        anchored_tx=decision.anchored_tx,
        sealed_at=decision.sealed_at,
        signed_decision=SignedDecision(
            primitive=decision_digest_primitive.hex(),
            signature=decision.signature,
            preimage_version=decision.preimage_version,
        ),
        roster_root=roster_root,
        threshold=motion.threshold,
        quorum_basis=motion.quorum_basis,
        quorum_threshold=motion.quorum_threshold,
    )


@router.get(
    "/{motion_id}/roster",
    response_model=RosterResponse,
    dependencies=[Depends(current_service)],
)
async def published_roster(
    motion_id: uuid.UUID,
    session: SessionDep,
    motion: MotionDep,
):
    if motion.motion_status not in (
        MotionStatus.open,
        MotionStatus.sealing,
        MotionStatus.sealed,
        MotionStatus.cancelled,
    ):
        raise HTTPException(status.HTTP_409_CONFLICT, detail="motion was not opened")

    roster = await session.scalar(
        select(RosterCommitment).where(RosterCommitment.motion_id == motion_id)
    )

    if not roster:
        if motion.motion_status == MotionStatus.cancelled:
            raise HTTPException(
                status.HTTP_409_CONFLICT, detail="motion was not opened"
            )
        raise HTTPException(
            status.HTTP_500_INTERNAL_SERVER_ERROR, detail="no commitment for a motion"
        )

    entries = (
        await session.scalars(
            select(RosterEntry)
            .where(RosterEntry.motion_id == motion_id)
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
            roster_leaf(motion_id, unit_id, weight)
            for unit_id, weight in collapsed_units.items()
        ]
        + [
            policy_leaf(
                motion_id,
                motion.threshold,
                motion.quorum_basis,
                motion.quorum_threshold,
            )
        ],
        roster.merkle_root,
    ):
        raise HTTPException(
            status.HTTP_500_INTERNAL_SERVER_ERROR,
            detail="rebuilt and provided root do not match",
        )

    roster_digest_primitive = roster_digest(
        motion_id,
        chain.Kind.ROSTER_ROOT,
        roster.preimage_version,
        bytes.fromhex(roster.merkle_root),
    )

    if not verify_signature(
        roster_digest_primitive,
        bytes.fromhex(roster.signature),
        chain.writer_address(settings.anchor_wallet_private_key),
    ):
        raise HTTPException(
            status.HTTP_500_INTERNAL_SERVER_ERROR,
            detail="could not verify roster digest signature",
        )

    return RosterResponse(
        motion_id=motion_id,
        frozen_at=roster.frozen_at,
        entries=[
            RosterEntryRead(unit_id=unit_id, weight=weight)
            for unit_id, weight in collapsed_units.items()
        ],
        roster_root=roster.merkle_root,
        signature=roster.signature,
        preimage_version=roster.preimage_version,
        threshold=motion.threshold,
        quorum_basis=motion.quorum_basis,
        quorum_threshold=motion.quorum_threshold,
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


@router.post(
    "/{motion_id}/cancel",
    status_code=status.HTTP_204_NO_CONTENT,
    dependencies=[Depends(dependency=current_service)],
)
async def cancel(motion_id: uuid.UUID, motion: MotionDep, session: SessionDep):
    motion = await lock_motion(motion_id, session)
    if motion.motion_status not in {
        MotionStatus.anchoring,
        MotionStatus.open,
        MotionStatus.cancelled,
    }:
        raise HTTPException(
            status.HTTP_409_CONFLICT, detail="motion is sealing or sealed"
        )
    _ = await session.execute(
        update(Motion)
        .where(Motion.id == motion_id)
        .values(motion_status=MotionStatus.cancelled)
    )
    await session.commit()
    return
