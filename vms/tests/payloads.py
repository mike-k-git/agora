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


class SignedRootResponseBody(TypedDict):
    root: str
    signature: str


class ReceiptResponseBody(TypedDict):
    motion_id: str
    unit_id: str
    choice: Literal["yes", "no", "withdrawn"]
    weight: str
    salt: str
    leaf_index: int
    leaf_count: int
    merkle_path: list[str]
    signed_root: SignedRootResponseBody


class TallyResponseBody(TypedDict):
    motion_id: str
    outcome: Literal["passed", "failed", "no_quorum"]
    tally_yes: str
    tally_no: str
    quorum_met: bool
    sealed_root: str
    anchored_tx: str
    sealed_at: str


class RosterEntryResponseBody(TypedDict):
    unit_id: str
    weight: str


class RosterResponseBody(TypedDict):
    motion_id: str
    frozen_at: str
    entries: list[RosterEntryResponseBody]


class BallotReceiptResponseBody(TypedDict):
    motion_id: str
    unit_id: str
    choice: Literal["yes", "no", "withdrawn"]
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


def open_motion_payload(
    motion_id: uuid.UUID,
    *,
    users: tuple[uuid.UUID, uuid.UUID],
    quorum_threshold: Decimal = DEFAULT_QUORUM_THRESHOLD,
    threshold: Decimal = DEFAULT_THRESHOLD,
) -> MotionPayload:
    unit_id = uuid.uuid4()
    unit_id2 = uuid.uuid4()
    return {
        "id": str(motion_id),
        "quorum_basis": QuorumBasis.headcount,
        "quorum_threshold": str(quorum_threshold),
        "threshold": str(threshold),
        "roster": [
            {
                "user_id": str(users[0]),
                "unit_id": str(unit_id),
                "weight": "2.5",
            },
            {
                "user_id": str(users[1]),
                "unit_id": str(unit_id2),
                "weight": "1.0000",
            },
        ],
    }
