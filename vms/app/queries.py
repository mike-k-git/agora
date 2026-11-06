import uuid
from contextlib import contextmanager
from decimal import Decimal

from fastapi import HTTPException, status
from sqlalchemy import func, select
from sqlalchemy.dialects.postgresql import distinct_on
from sqlalchemy.exc import DBAPIError
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import aliased

from app.merkle import ballot_leaf, commitment
from app.models import (
    BallotEvent,
    Choice,
    ErasedSubject,
    Motion,
    QuorumBasis,
    RosterCommitment,
    RosterEntry,
)
from app.proof import roster_tree

LATEST_FIRST = (BallotEvent.seq.desc(),)

LOCK_NOT_AVAILABLE = "55P03"

# One key covers all subjects, so an erasure waits for every open in progress.
# The upgrade is one key per subject, which is limited by shared memory.
# On Postgres 18, 12,000 keys worked and 20,000 failed (04-10-2026).
TOMBSTONE_LOCK = 5990916393468212997


@contextmanager
def translate_lock_timeout():
    try:
        yield
    except DBAPIError as e:
        if getattr(e.orig, "sqlstate", None) != LOCK_NOT_AVAILABLE:
            raise
        raise HTTPException(
            status.HTTP_503_SERVICE_UNAVAILABLE, detail="lock is not available"
        ) from e


async def latest_ballot(
    motion_id: uuid.UUID, unit_id: uuid.UUID, session: AsyncSession
) -> BallotEvent | None:
    return await session.scalar(
        select(BallotEvent)
        .where(BallotEvent.motion_id == motion_id, BallotEvent.unit_id == unit_id)
        .order_by(*LATEST_FIRST)
        .limit(1)
    )


async def get_voter_entries(
    motion_id: uuid.UUID, user_id: uuid.UUID, session: AsyncSession
) -> dict[uuid.UUID, RosterEntry]:
    with translate_lock_timeout():
        entries_result = (
            await session.scalars(
                select(RosterEntry)
                .where(
                    RosterEntry.motion_id == motion_id,
                    RosterEntry.user_id == user_id,
                    ~select(ErasedSubject.subject_id)
                    .where(ErasedSubject.subject_id == user_id)
                    .exists(),
                )
                .order_by(RosterEntry.unit_id)
                .with_for_update(read=True)
            )
        ).all()

    if not entries_result:
        raise HTTPException(status.HTTP_403_FORBIDDEN, detail="voter is not authorized")

    return {e.unit_id: e for e in entries_result}


async def get_live_ballots(
    motion_id: uuid.UUID, session: AsyncSession
) -> list[BallotEvent]:
    live = await session.scalars(
        select(BallotEvent)
        .where(BallotEvent.motion_id == motion_id)
        .ext(distinct_on(BallotEvent.unit_id))
        .order_by(BallotEvent.unit_id, *LATEST_FIRST)
    )

    return [ballot for ballot in live if ballot.choice != Choice.withdrawn]


async def subject_ballots(
    subject_id: uuid.UUID, session: AsyncSession
) -> list[tuple[RosterEntry, BallotEvent | None]]:
    motions = select(RosterEntry.motion_id).where(RosterEntry.user_id == subject_id)
    latest = (
        select(BallotEvent)
        .where(BallotEvent.motion_id.in_(motions))
        .ext(distinct_on(BallotEvent.motion_id, BallotEvent.unit_id))
        .order_by(BallotEvent.motion_id, BallotEvent.unit_id, *LATEST_FIRST)
        .subquery()
    )
    ballot = aliased(BallotEvent, latest)
    rows = await session.execute(
        select(RosterEntry, ballot)
        .outerjoin(
            ballot,
            (ballot.motion_id == RosterEntry.motion_id)
            & (ballot.unit_id == RosterEntry.unit_id),
        )
        .where(RosterEntry.user_id == subject_id)
        .order_by(RosterEntry.motion_id, RosterEntry.unit_id)
    )
    return [(e, b) for e, b in rows]


def leaf_of(ballot: BallotEvent) -> bytes:
    return ballot_leaf(
        ballot.motion_id,
        commitment(ballot.unit_id, bytes.fromhex(ballot.salt)),
        ballot.choice,
        ballot.weight,
    )


async def lock_motion(motion_id: uuid.UUID, session: AsyncSession) -> Motion:
    with translate_lock_timeout():
        motion = await session.get(
            Motion, motion_id, with_for_update=True, populate_existing=True
        )
    if motion is None:
        raise RuntimeError("MotionDep resolved this row in the same transaction")
    return motion


async def verify_seal(
    motion_id: uuid.UUID,
    threshold: Decimal,
    quorum_basis: QuorumBasis,
    quorum_threshold: Decimal,
    roster_anchor: bytes,
    session: AsyncSession,
) -> tuple[uuid.UUID, dict[uuid.UUID, Decimal]]:
    roster_commitment = await session.scalar(
        select(RosterCommitment).where(RosterCommitment.motion_id == motion_id)
    )

    # first, the on-chain check, 409: the motion is not opened
    # second, a database check, 500: the data is tampered
    # third, a database check, 500: the local anchor and the on-chain anchor disagree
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
            select(RosterEntry).where(RosterEntry.motion_id == motion_id)
        )
    ).all()

    units, root = roster_tree(
        motion_id,
        ((e.unit_id, e.weight) for e in roster_entries),
        threshold,
        quorum_basis,
        quorum_threshold,
    )

    if root != roster_anchor:
        raise HTTPException(
            status.HTTP_409_CONFLICT,
            detail="roster_diverged_from_anchor",
        )

    return roster_commitment.id, units


async def tombstoned_subjects(
    user_ids: list[uuid.UUID], session: AsyncSession
) -> set[uuid.UUID]:
    return set(
        (
            await session.scalars(
                select(ErasedSubject.subject_id).where(
                    ErasedSubject.subject_id.in_(user_ids)
                )
            )
        ).all()
    )


async def lock_tombstones(session: AsyncSession, *, exclusive: bool) -> None:
    lock = (
        func.pg_advisory_xact_lock if exclusive else func.pg_advisory_xact_lock_shared
    )
    with translate_lock_timeout():
        _ = await session.execute(select(lock(TOMBSTONE_LOCK)))
