import enum
import uuid
from datetime import datetime
from decimal import Decimal

from pydantic import BaseModel, ConfigDict, field_serializer

from app.merkle import canonical_eligible, canonical_reason, canonical_weight
from app.models import Choice, MotionStatus, Outcome, QuorumBasis


class MotionRead(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: uuid.UUID
    threshold: Decimal
    quorum_basis: QuorumBasis
    quorum_threshold: Decimal
    motion_status: MotionStatus


class CastChoice(enum.StrEnum):
    yes = "yes"
    no = "no"
    abstain = "abstain"


class BallotCreate(BaseModel):
    unit_id: uuid.UUID
    choice: CastChoice


class BallotReceipt(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    motion_id: uuid.UUID
    unit_id: uuid.UUID
    choice: Choice
    salt: str
    leaf_hash: str


class SignedRoot(BaseModel):
    root: str
    signature: str


class Receipt(BaseModel):
    motion_id: uuid.UUID
    unit_id: uuid.UUID
    choice: Choice
    weight: Decimal
    salt: str
    leaf_index: int
    leaf_count: int
    merkle_path: list[str]
    signed_root: SignedRoot

    @field_serializer("weight")
    def serialize_weight(self, v: Decimal) -> str:
        return canonical_weight(v)


class TallyLeaf(BaseModel):
    choice: Choice
    weight: Decimal
    commitment: str

    @field_serializer("weight")
    def serialize_weight(self, v: Decimal) -> str:
        return canonical_weight(v)


class TallyResponce(BaseModel):
    motion_id: uuid.UUID
    outcome: Outcome
    tally_yes: Decimal
    tally_no: Decimal
    tally_abstain: Decimal
    quorum_met: bool
    sealed_root: str
    anchored_tx: str
    sealed_at: datetime
    leaves: list[TallyLeaf]
    participants: list[uuid.UUID]


class RosterEntryRead(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    unit_id: uuid.UUID
    weight: Decimal
    eligible: bool
    reason: str | None

    @field_serializer("weight")
    def serialize_weight(self, v: Decimal) -> str:
        return canonical_weight(v)

    @field_serializer("eligible")
    def serialize_eligible(self, e: bool) -> str:
        return canonical_eligible(e)

    @field_serializer("reason")
    def serialize_reason(self, r: str | None) -> str:
        return canonical_reason(r)


class RosterResponce(BaseModel):
    motion_id: uuid.UUID
    frozen_at: datetime
    entries: list[RosterEntryRead]
