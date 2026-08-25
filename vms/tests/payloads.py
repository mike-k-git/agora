import uuid
from decimal import Decimal
from typing import TypedDict

DEFAULT_THRESHOLD = Decimal("0.5000")
DEFAULT_QUORUM_THRESHOLD = Decimal("0.5000")


class RosterEntryPayload(TypedDict):
    user_id: str
    unit_id: str
    weight: str


class MotionPayload(TypedDict):
    id: str
    quorum_basis: str
    quorum_threshold: str
    threshold: str
    roster: list[RosterEntryPayload]


def open_motion_payload(
    motion_id: uuid.UUID,
    *,
    users: tuple[uuid.UUID, uuid.UUID],
    quorum_threshold: Decimal = DEFAULT_QUORUM_THRESHOLD,
    threshold: Decimal = DEFAULT_THRESHOLD
) -> MotionPayload:
    unit_id = uuid.uuid4()
    unit_id2 = uuid.uuid4()
    return {
        "id": str(motion_id),
        "quorum_basis": "headcount",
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
