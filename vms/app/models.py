import enum
import uuid
from datetime import datetime
from decimal import Decimal

from sqlalchemy import (
    BigInteger,
    DateTime,
    ForeignKey,
    Identity,
    Index,
    Numeric,
    String,
    UniqueConstraint,
    func,
)
from sqlalchemy import Enum as SAEnum
from sqlalchemy.orm import Mapped, mapped_column
from sqlalchemy.schema import SchemaItem

from app.base import Base


class QuorumBasis(enum.StrEnum):
    weight = "weight"
    headcount = "headcount"


class MotionStatus(enum.StrEnum):
    anchoring = "anchoring"
    open = "open"
    sealing = "sealing"
    sealed = "sealed"
    cancelled = "cancelled"


class Choice(enum.StrEnum):
    yes = "yes"
    no = "no"
    withdrawn = "withdrawn"


class Outcome(enum.StrEnum):
    passed = "passed"
    failed = "failed"
    no_quorum = "no_quorum"


class Motion(Base):
    __tablename__: str = "motion"

    id: Mapped[uuid.UUID] = mapped_column(primary_key=True)
    threshold: Mapped[Decimal] = mapped_column(Numeric(5, 4))
    quorum_basis: Mapped[QuorumBasis] = mapped_column(
        SAEnum(QuorumBasis, name="quorum_basis")
    )
    quorum_threshold: Mapped[Decimal] = mapped_column(Numeric(5, 4))
    motion_status: Mapped[MotionStatus] = mapped_column(
        SAEnum(MotionStatus, name="motion_status"), default=MotionStatus.anchoring
    )


class RosterEntry(Base):
    __tablename__: str = "roster_entry"
    __table_args__: tuple[SchemaItem, ...] = (
        UniqueConstraint("motion_id", "user_id", "unit_id", name="uc_roster_user_unit"),
        Index("ix_roster_entry_user_id", "user_id"),
    )

    id: Mapped[uuid.UUID] = mapped_column(primary_key=True, default=uuid.uuid4)
    motion_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("motion.id"))
    unit_id: Mapped[uuid.UUID] = mapped_column()
    user_id: Mapped[uuid.UUID | None] = mapped_column()
    weight: Mapped[Decimal] = mapped_column(Numeric(10, 4))


class RosterCommitment(Base):
    __tablename__: str = "roster_commitment"

    id: Mapped[uuid.UUID] = mapped_column(primary_key=True, default=uuid.uuid4)
    motion_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("motion.id"), unique=True)
    merkle_root: Mapped[str] = mapped_column(String(255))
    signature: Mapped[str] = mapped_column(String(255))
    preimage_version: Mapped[int] = mapped_column()
    anchored_tx: Mapped[str] = mapped_column(String(255))
    frozen_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.clock_timestamp()
    )

    def commitment_key(self) -> tuple[str]:
        """Return the fields that the roster anchor commits to.

        The anchored value is the Merkle root. The tx hash and the
        signature are results of the anchor, not inputs to it.
        """
        return (self.merkle_root,)


class BallotEvent(Base):
    __tablename__: str = "ballot_event"

    id: Mapped[uuid.UUID] = mapped_column(primary_key=True, default=uuid.uuid4)
    motion_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("motion.id"))
    unit_id: Mapped[uuid.UUID] = mapped_column()
    choice: Mapped[Choice] = mapped_column(SAEnum(Choice, name="choice"))
    weight: Mapped[Decimal] = mapped_column(Numeric(10, 4))
    salt: Mapped[str] = mapped_column(String(255))
    leaf_hash: Mapped[str] = mapped_column(String(255))
    cast_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), default=func.clock_timestamp()
    )
    seq: Mapped[int] = mapped_column(BigInteger, Identity())


class Decision(Base):
    __tablename__: str = "decision"

    id: Mapped[uuid.UUID] = mapped_column(primary_key=True, default=uuid.uuid4)
    motion_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("motion.id"), unique=True)
    roster_commitment_id: Mapped[uuid.UUID] = mapped_column(
        ForeignKey("roster_commitment.id")
    )
    outcome: Mapped[Outcome] = mapped_column(SAEnum(Outcome, name="outcome"))
    tally_yes: Mapped[Decimal] = mapped_column(Numeric(18, 4))
    tally_no: Mapped[Decimal] = mapped_column(Numeric(18, 4))
    quorum_met: Mapped[bool] = mapped_column()
    sealed_root: Mapped[str] = mapped_column(String(255))
    anchored_tx: Mapped[str] = mapped_column(String(255))
    sealed_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))
    signature: Mapped[str] = mapped_column(String(255))
    preimage_version: Mapped[int] = mapped_column()

    def commitment_key(self) -> tuple[Outcome, Decimal, Decimal, bool, str, int]:
        """Return the fields of this row that feed `decision_digest`.

        The digest also takes the motion id, the kind, the roster root and
        the parameters of the motion. Two rows of one motion hold equal
        values for these. The tx hash, the seal time, the signature and the
        roster row id are not inputs.
        """
        return (
            self.outcome,
            self.tally_yes,
            self.tally_no,
            self.quorum_met,
            self.sealed_root,
            self.preimage_version,
        )


class ErasedSubject(Base):
    __tablename__: str = "erased_subject"
    __table_args__: tuple[SchemaItem, ...] = (
        Index("ix_erased_subject_event_id", "event_id", unique=True),
    )

    subject_id: Mapped[uuid.UUID] = mapped_column(primary_key=True)
    erased_at: Mapped[str] = mapped_column(String(24))
    event_id: Mapped[uuid.UUID] = mapped_column()
    type: Mapped[str] = mapped_column(String(255))
    schema_version: Mapped[int] = mapped_column()
