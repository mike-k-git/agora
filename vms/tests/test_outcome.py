import uuid
from decimal import Decimal as D

import pytest

from app.models import BallotEvent, Choice, Outcome, QuorumBasis
from app.outcome import decide, quorum, tally


def test_tally_mixed_weights():
    events: list[BallotEvent] = [
        BallotEvent(choice=Choice.yes, weight=D("1.5")),
        BallotEvent(choice=Choice.yes, weight=D("1.5")),
        BallotEvent(choice=Choice.no, weight=D("1.0")),
    ]
    assert tally(events) == (D("3.0"), D("1.0"))


def test_tally_empty_live():
    assert tally([]) == (D("0.0"), D("0.0"))


def test_tally_withdrawn_guard():
    with pytest.raises(ValueError):
        _ = tally([BallotEvent(choice=Choice.withdrawn, weight=D("1.0"))])


def test_tally_decimal_exact():
    events: list[BallotEvent] = [
        BallotEvent(choice=Choice.yes, weight=D("0.3333")),
        BallotEvent(choice=Choice.yes, weight=D("0.3333")),
    ]
    assert tally(events) == (D("0.6666"), D("0.0"))


@pytest.mark.parametrize(
    ("live", "eligible", "basis", "threshold", "expected"),
    [
        (
            [
                BallotEvent(choice=Choice.yes, weight=D("1.0000")),
                BallotEvent(choice=Choice.yes, weight=D("1.0000")),
            ],
            {
                uuid.uuid4(): D("1.0000"),
                uuid.uuid4(): D("1.0000"),
                uuid.uuid4(): D("1.0000"),
            },
            QuorumBasis.headcount,
            D("0.5"),
            True,
        ),
        (
            [
                BallotEvent(choice=Choice.yes, weight=D("1.0000")),
            ],
            {
                uuid.uuid4(): D("1.0000"),
                uuid.uuid4(): D("1.0000"),
                uuid.uuid4(): D("1.0000"),
            },
            QuorumBasis.headcount,
            D("0.5"),
            False,
        ),
        (
            [
                BallotEvent(choice=Choice.yes, weight=D("2.5000")),
            ],
            {
                uuid.uuid4(): D("2.5000"),
                uuid.uuid4(): D("1.0000"),
                uuid.uuid4(): D("1.0000"),
            },
            QuorumBasis.weight,
            D("0.5"),
            True,
        ),
        (
            [
                BallotEvent(choice=Choice.yes, weight=D("1.0000")),
                BallotEvent(choice=Choice.yes, weight=D("1.0000")),
            ],
            {
                uuid.uuid4(): D("2.5000"),
                uuid.uuid4(): D("1.0000"),
                uuid.uuid4(): D("1.0000"),
            },
            QuorumBasis.weight,
            D("0.5"),
            False,
        ),
        (
            [
                BallotEvent(choice=Choice.yes, weight=D("1.0000")),
                BallotEvent(choice=Choice.yes, weight=D("1.0000")),
            ],
            {
                uuid.uuid4(): D("2.0000"),
                uuid.uuid4(): D("1.0000"),
                uuid.uuid4(): D("1.0000"),
            },
            QuorumBasis.weight,
            D("0.5001"),
            False,
        ),
        (
            [
                BallotEvent(choice=Choice.yes, weight=D("1.0000")),
                BallotEvent(choice=Choice.yes, weight=D("1.0000")),
            ],
            {
                uuid.uuid4(): D("2.0000"),
                uuid.uuid4(): D("1.0000"),
                uuid.uuid4(): D("1.0000"),
                uuid.uuid4(): D("1.0000"),
            },
            QuorumBasis.headcount,
            D("0.5001"),
            False,
        ),
        (
            [
                BallotEvent(choice=Choice.yes, weight=D("1.0000")),
                BallotEvent(choice=Choice.yes, weight=D("1.0000")),
            ],
            {
                uuid.uuid4(): D("2.0000"),
                uuid.uuid4(): D("1.0000"),
                uuid.uuid4(): D("1.0000"),
            },
            QuorumBasis.weight,
            D("0.5000"),
            True,
        ),
        (
            [
                BallotEvent(choice=Choice.yes, weight=D("1.0000")),
                BallotEvent(choice=Choice.yes, weight=D("1.0000")),
            ],
            {
                uuid.uuid4(): D("2.0000"),
                uuid.uuid4(): D("1.0000"),
                uuid.uuid4(): D("1.0000"),
                uuid.uuid4(): D("1.0000"),
            },
            QuorumBasis.headcount,
            D("0.5000"),
            True,
        ),
        (
            [],
            {},
            QuorumBasis.headcount,
            D("0"),
            False,
        ),
    ],
    ids=[
        "headcount_met",
        "headcount_not_met",
        "weight_met",
        "weight_not_met",
        "below_threshold_weight",
        "below_threshold_headcount",
        "at_threshold_weight",
        "at_threshold_headcount",
        "zero_eligible",
    ],
)
def test_quorum(
    live: list[BallotEvent],
    eligible: dict[uuid.UUID, D],
    basis: QuorumBasis,
    threshold: D,
    expected: bool,
):
    assert quorum(live, eligible, basis, threshold) == expected


@pytest.mark.parametrize(
    ("yes", "no", "quorum_met", "threshold", "expected"),
    [
        (D("5"), D("0"), False, D("0.5"), Outcome.no_quorum),
        (D("0"), D("0"), True, D("0.5"), Outcome.failed),
        (D("1"), D("1"), True, D("0.5"), Outcome.passed),
        (D("1"), D("2"), True, D("0.5"), Outcome.failed),
        (D("3"), D("0"), True, D("1.0"), Outcome.passed),
        (D("3"), D("1"), True, D("1.0"), Outcome.failed),
        (D("6667"), D("3333"), True, D("0.6667"), Outcome.passed),
        (D("2"), D("1"), True, D("0.6667"), Outcome.failed),
    ],
    ids=[
        "no_quorum",
        "zero_votes",
        "at_threshold",
        "below",
        "unanimous_pass",
        "unanimous_fail",
        "exact_boundary",
        "precision_below",
    ],
)
def test_decide(yes: D, no: D, quorum_met: bool, threshold: D, expected: Outcome):
    assert decide(yes, no, quorum_met, threshold) == expected
