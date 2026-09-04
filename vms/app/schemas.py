import enum
import re
import uuid
from datetime import datetime
from decimal import Decimal
from typing import Annotated, ClassVar, Literal

from pydantic import BaseModel, BeforeValidator, ConfigDict, Field, field_serializer
from pydantic.alias_generators import to_camel

from app.merkle import canonical_weight
from app.models import Choice, MotionStatus, Outcome, QuorumBasis


class RosterRow(BaseModel):
    user_id: uuid.UUID
    unit_id: uuid.UUID
    weight: Decimal = Field(gt=0, max_digits=10, decimal_places=4)


class MotionOpen(BaseModel):
    id: uuid.UUID
    threshold: Decimal = Field(gt=0, le=1, max_digits=5, decimal_places=4)
    quorum_basis: QuorumBasis
    quorum_threshold: Decimal = Field(ge=0, le=1, max_digits=5, decimal_places=4)
    roster: list[RosterRow]


class CastChoice(enum.StrEnum):
    yes = "yes"
    no = "no"


class BallotCreate(BaseModel):
    choice: CastChoice
    unit_id: uuid.UUID


class BallotReceipt(BaseModel):
    model_config: ClassVar[ConfigDict] = ConfigDict(from_attributes=True)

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


class TallyResponse(BaseModel):
    motion_id: uuid.UUID
    outcome: Outcome
    tally_yes: Decimal
    tally_no: Decimal
    quorum_met: bool
    sealed_root: str
    anchored_tx: str
    sealed_at: datetime


class RosterEntryRead(BaseModel):
    unit_id: uuid.UUID
    weight: Decimal

    @field_serializer("weight")
    def serialize_weight(self, v: Decimal) -> str:
        return canonical_weight(v)


class RosterResponse(BaseModel):
    motion_id: uuid.UUID
    frozen_at: datetime
    entries: list[RosterEntryRead]


class MotionState(BaseModel):
    motion_id: uuid.UUID
    motion_status: MotionStatus
    anchored_tx: str | None
    on_chain: bool | None


class TxHash(BaseModel):
    tx_hash: str


def _reject_uppercase(v: object) -> object:
    if isinstance(v, str) and v != str(uuid.UUID(v)):
        raise ValueError("uuid must be lowercase and hyphenated")
    return v


LowercaseUUID = Annotated[uuid.UUID, BeforeValidator(_reject_uppercase)]


def _reject_malformed_erased_at(v: object) -> object:
    if isinstance(v, str):
        if not re.fullmatch(r"\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z", v):
            raise ValueError("timestamp must be formatted as 2026-08-11T10:00:00.000Z")
        try:
            _ = datetime.strptime(v, "%Y-%m-%dT%H:%M:%S.%fZ")
        except ValueError as exc:
            raise ValueError("timestamp must be valid date time") from exc
    return v


FormattedErasedAt = Annotated[str, BeforeValidator(_reject_malformed_erased_at)]


class AccountErased(BaseModel):
    model_config: ClassVar[ConfigDict] = ConfigDict(
        alias_generator=to_camel, populate_by_name=False, extra="forbid"
    )

    type: Literal["core.account-erased.v1"]
    schema_version: Literal[1]
    subject_id: LowercaseUUID
    erased_at: FormattedErasedAt
