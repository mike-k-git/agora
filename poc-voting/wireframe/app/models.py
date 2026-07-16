import enum
import uuid
from datetime import datetime
from decimal import Decimal

from sqlalchemy import DateTime, ForeignKey, Numeric, String, Text, func, text
from sqlalchemy import Enum as SAEnum
from sqlalchemy.orm import Mapped, mapped_column

from app.db import Base


class QuorumBasis(enum.StrEnum):
    weight = "weight"
    headcount = "headcount"


class MotionStatus(enum.StrEnum):
    draft = "draft"
    anchoring = "anchoring"
    open = "open"
    sealing = "sealing"
    closed = "closed"
    cancelled = "cancelled"
    anchor_failed = "anchor_failed"
    seal_failed = "seal_failed"


class Choice(enum.StrEnum):
    yes = "yes"
    no = "no"
    abstain = "abstain"
    withdrawn = "withdrawn"


class Outcome(enum.StrEnum):
    passed = "passed"
    failed = "failed"
    no_quorum = "no_quorum"


class Motion(Base):
    __tablename__ = "motion"

    id: Mapped[uuid.UUID] = mapped_column(primary_key=True, default=uuid.uuid4)
    threshold: Mapped[Decimal] = mapped_column(Numeric(5, 4), default=Decimal("0.5"))
    quorum_basis: Mapped[QuorumBasis] = mapped_column(
        SAEnum(QuorumBasis, name="quorum_basis"), default=QuorumBasis.headcount
    )
    quorum_threshold: Mapped[Decimal] = mapped_column(
        Numeric(5, 4), default=Decimal("0.5")
    )
    motion_status: Mapped[MotionStatus] = mapped_column(
        SAEnum(MotionStatus, name="motion_status"), default=MotionStatus.draft
    )


class RosterEntry(Base):
    __tablename__ = "roster_entry"

    id: Mapped[uuid.UUID] = mapped_column(primary_key=True, default=uuid.uuid4)
    motion_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("motion.id"))
    unit_id: Mapped[uuid.UUID] = mapped_column()
    weight: Mapped[Decimal] = mapped_column(Numeric(10, 4), default=Decimal("1.0"))
    eligible: Mapped[bool] = mapped_column(default=True, server_default=text("true"))
    reason: Mapped[str | None] = mapped_column(String(255))


class RosterCommitment(Base):
    __tablename__ = "roster_commitment"

    id: Mapped[uuid.UUID] = mapped_column(primary_key=True, default=uuid.uuid4)
    motion_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("motion.id"))
    merkle_root: Mapped[str] = mapped_column(String(255))
    signature: Mapped[str] = mapped_column(String(255))
    anchored_tx: Mapped[str] = mapped_column(String(255))
    frozen_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now()
    )


class BallotEvent(Base):
    __tablename__ = "ballot_event"

    id: Mapped[uuid.UUID] = mapped_column(primary_key=True, default=uuid.uuid4)
    motion_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("motion.id"))
    unit_id: Mapped[uuid.UUID] = mapped_column()
    choice: Mapped[Choice] = mapped_column(SAEnum(Choice, name="choice"))
    weight: Mapped[Decimal] = mapped_column(Numeric(10, 4), default=Decimal("1.0"))
    salt: Mapped[str] = mapped_column(String(255))
    leaf_hash: Mapped[str] = mapped_column(String(255))
    cast_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now()
    )


class Decision(Base):
    __tablename__ = "decision"

    id: Mapped[uuid.UUID] = mapped_column(primary_key=True, default=uuid.uuid4)
    motion_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("motion.id"))
    roster_commitment_id: Mapped[uuid.UUID] = mapped_column(
        ForeignKey("roster_commitment.id")
    )
    outcome: Mapped[Outcome] = mapped_column(SAEnum(Outcome, name="outcome"))
    tally_yes: Mapped[Decimal] = mapped_column(Numeric(10, 4))
    tally_no: Mapped[Decimal] = mapped_column(Numeric(10, 4))
    tally_abstain: Mapped[Decimal] = mapped_column(Numeric(10, 4))
    quorum_met: Mapped[bool] = mapped_column()
    sealed_root: Mapped[str] = mapped_column(String(255))
    anchored_tx: Mapped[str] = mapped_column(String(255))
    sealed_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))
    signature: Mapped[str] = mapped_column(String(255))
