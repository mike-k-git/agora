import uuid
from decimal import Decimal
from typing import Literal, TypedDict

from app.models import QuorumBasis

DEFAULT_THRESHOLD = Decimal("0.5000")
DEFAULT_QUORUM_THRESHOLD = Decimal("0.5000")


class RosterEntryPayload(TypedDict):
    user_id: str
    unit_id: str
    weight: str


class MotionPayload(TypedDict):
    id: str
    quorum_basis: QuorumBasis
    quorum_threshold: str
    threshold: str
    roster: list[RosterEntryPayload]


class SignedDecisionResponseBody(TypedDict):
    primitive: str
    signature: str
    preimage_version: int


QuorumBasisResponseBody = Literal["weight", "headcount"]
ChoiceResponseBody = Literal["yes", "no", "withdrawn"]
OutcomeResponseBody = Literal["passed", "failed", "no_quorum"]
MotionStatusResponseBody = Literal[
    "anchoring", "open", "sealing", "sealed", "cancelled"
]


class ReceiptResponseBody(TypedDict):
    motion_id: str
    unit_id: str
    choice: ChoiceResponseBody
    weight: str
    salt: str
    leaf_index: int
    leaf_count: int
    merkle_path: list[str]
    signed_decision: SignedDecisionResponseBody
    sealed_root: str
    roster_root: str
    threshold: str
    quorum_basis: QuorumBasisResponseBody
    quorum_threshold: str
    tally_yes: str
    tally_no: str
    quorum_met: bool
    outcome: OutcomeResponseBody


class TallyResponseBody(TypedDict):
    motion_id: str
    outcome: OutcomeResponseBody
    tally_yes: str
    tally_no: str
    quorum_met: bool
    sealed_root: str
    leaf_count: int
    anchored_tx: str
    sealed_at: str
    signed_decision: SignedDecisionResponseBody
    roster_root: str
    threshold: str
    quorum_basis: QuorumBasisResponseBody
    quorum_threshold: str


class RosterEntryResponseBody(TypedDict):
    unit_id: str
    weight: str


class RosterResponseBody(TypedDict):
    motion_id: str
    frozen_at: str
    entries: list[RosterEntryResponseBody]
    roster_root: str
    signature: str
    preimage_version: int
    threshold: str
    quorum_basis: QuorumBasisResponseBody
    quorum_threshold: str


class BallotReceiptResponseBody(TypedDict):
    motion_id: str
    unit_id: str
    choice: ChoiceResponseBody
    salt: str
    leaf_hash: str


class SecurityScheme(TypedDict):
    type: str
    scheme: str
    bearerFormat: str
    description: str


SecurityRequirement = dict[str, list[str]]


class Operation(TypedDict):
    security: list[SecurityRequirement]


class Components(TypedDict):
    securitySchemes: dict[str, SecurityScheme]


class OpenAPISchema(TypedDict):
    components: Components
    paths: dict[str, dict[str, Operation]]


class MotionStateResponseBody(TypedDict):
    motion_id: str
    motion_status: MotionStatusResponseBody
    anchored_tx: str | None
    on_chain: bool | None


class UnitBallotResponseBody(TypedDict):
    motion_id: str
    unit_id: str
    weight: str
    choice: ChoiceResponseBody | None
    cast_at: str | None


class SubjectBallotsResponseBody(TypedDict):
    unit_ballots: list[UnitBallotResponseBody]


def open_motion_payload(
    motion_id: uuid.UUID,
    *,
    users: tuple[uuid.UUID, uuid.UUID],
    units: tuple[uuid.UUID, uuid.UUID],
    quorum_threshold: Decimal = DEFAULT_QUORUM_THRESHOLD,
    threshold: Decimal = DEFAULT_THRESHOLD,
) -> MotionPayload:
    return {
        "id": str(motion_id),
        "quorum_basis": QuorumBasis.headcount,
        "quorum_threshold": str(quorum_threshold),
        "threshold": str(threshold),
        "roster": [
            {
                "user_id": str(users[0]),
                "unit_id": str(units[0]),
                "weight": "2.5",
            },
            {
                "user_id": str(users[1]),
                "unit_id": str(units[1]),
                "weight": "1.0000",
            },
        ],
    }
