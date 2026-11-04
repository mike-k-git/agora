import uuid
from datetime import UTC, datetime
from decimal import Decimal

import pytest

from app.models import Decision, Outcome, RosterCommitment

MOTION_ID, ROSTER_ID = uuid.uuid4(), uuid.uuid4()


def roster(merkle_root: bytes = b"\xab" * 32) -> RosterCommitment:
    return RosterCommitment(
        motion_id=MOTION_ID,
        merkle_root=merkle_root.hex(),
        signature="",
        preimage_version=1,
        anchored_tx="0x01",
    )


def decision(**changes: object) -> Decision:
    base = {
        "motion_id": MOTION_ID,
        "roster_commitment_id": ROSTER_ID,
        "outcome": Outcome.passed,
        "tally_yes": Decimal("3"),
        "tally_no": Decimal("1"),
        "quorum_met": True,
        "sealed_root": (b"\xab" * 32).hex(),
        "anchored_tx": "0x01",
        "sealed_at": datetime(2026, 1, 1, tzinfo=UTC),
        "signature": "",
        "preimage_version": 1,
    }
    return Decision(**(base | changes))


def test_a_roster_key():
    assert roster().commitment_key() == roster().commitment_key()
    assert roster(b"\xcd" * 32).commitment_key() != roster().commitment_key()


CHANGES: list[dict[str, object]] = [
    {"outcome": Outcome.failed},
    {"tally_yes": Decimal("4")},
    {"tally_no": Decimal("2")},
    {"quorum_met": False},
    {"sealed_root": (b"\xcd" * 32).hex()},
    {"preimage_version": 2},
]


@pytest.mark.parametrize(
    "change",
    CHANGES,
    ids=[next(iter(c)) for c in CHANGES],
)
def test_a_decision_key_holds_each_field(change: dict[str, object]):
    assert decision(**change).commitment_key() != decision().commitment_key()


def test_a_decision_key_ignores_the_other_fields():
    other = decision(
        anchored_tx="0x02",
        sealed_at=datetime(2026, 1, 2, tzinfo=UTC),
        signature="ff",
        roster_commitment_id=uuid.uuid4(),
        tally_yes=Decimal("3.0000"),
    )
    assert other.commitment_key() == decision().commitment_key()
