from decimal import Decimal as D

import pytest

from app.models import BallotEvent, Choice, Outcome, QuorumBasis, RosterEntry
from app.outcome import decide, quorum, tally


def test_tally_mixed_weights():
    events: list[BallotEvent] = [
        BallotEvent(choice=Choice.yes, weight=D("1.5")),
        BallotEvent(choice=Choice.yes, weight=D("1.5")),
        BallotEvent(choice=Choice.no, weight=D("1.0")),
        BallotEvent(choice=Choice.abstain, weight=D("0.5")),
    ]
    assert tally(events) == (D("3.0"), D("1.0"), D("0.5"))


def test_tally_empty_live():
    assert tally([]) == (D("0.0"), D("0.0"), D("0.0"))


def test_tally_all_abstain():
    events: list[BallotEvent] = [
        BallotEvent(choice=Choice.abstain, weight=D("2.0")),
        BallotEvent(choice=Choice.abstain, weight=D("1.0")),
    ]
    assert tally(events) == (D("0.0"), D("0.0"), D("3.0"))


def test_tally_withdrawn_guard():
    with pytest.raises(ValueError):
        tally([BallotEvent(choice=Choice.withdrawn, weight=D("1.0"))])


def test_tally_decimal_exact():
    events: list[BallotEvent] = [
        BallotEvent(choice=Choice.yes, weight=D("0.3333")),
        BallotEvent(choice=Choice.yes, weight=D("0.3333")),
    ]
    assert tally(events) == (D("0.6666"), D("0.0"), D("0.0"))


FIXTURE_LIVE = [
    BallotEvent(choice=Choice.yes, weight=D("1.0")),
    BallotEvent(choice=Choice.yes, weight=D("1.0")),
    BallotEvent(choice=Choice.no, weight=D("10.0")),
    BallotEvent(choice=Choice.abstain, weight=D("1.0")),
    BallotEvent(choice=Choice.abstain, weight=D("1.0")),
    BallotEvent(choice=Choice.abstain, weight=D("1.0")),
    BallotEvent(choice=Choice.abstain, weight=D("1.0")),
    BallotEvent(choice=Choice.abstain, weight=D("1.0")),
    BallotEvent(choice=Choice.abstain, weight=D("1.0")),
]

FIXTURE_ELIGIBLE = [
    RosterEntry(weight=D("1.0")),
    RosterEntry(weight=D("1.0")),
    RosterEntry(weight=D("10.0")),
    RosterEntry(weight=D("1.0")),
    RosterEntry(weight=D("1.0")),
    RosterEntry(weight=D("1.0")),
    RosterEntry(weight=D("1.0")),
    RosterEntry(weight=D("1.0")),
    RosterEntry(weight=D("1.0")),
    RosterEntry(weight=D("1.0")),
]


@pytest.mark.parametrize(
    ("live", "eligible", "basis", "threshold", "expected"),
    [
        (
            FIXTURE_LIVE[:2],
            FIXTURE_ELIGIBLE[:3],
            QuorumBasis.headcount,
            D("0.5"),
            True,
        ),
        (
            FIXTURE_LIVE[:3],
            FIXTURE_ELIGIBLE[:7],
            QuorumBasis.headcount,
            D("0.5"),
            False,
        ),
        (
            FIXTURE_LIVE[:3],
            FIXTURE_ELIGIBLE[:7],
            QuorumBasis.weight,
            D("0.5"),
            True,
        ),
        (
            FIXTURE_LIVE[:2],
            FIXTURE_ELIGIBLE[:3],
            QuorumBasis.weight,
            D("0.5"),
            False,
        ),
        (
            FIXTURE_LIVE,
            FIXTURE_ELIGIBLE,
            QuorumBasis.headcount,
            D("0.9001"),
            False,
        ),
        (
            FIXTURE_LIVE,
            FIXTURE_ELIGIBLE,
            QuorumBasis.headcount,
            D("0.9000"),
            True,
        ),
        (
            FIXTURE_LIVE,
            [],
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
        "below_threshold",
        "at_threshold",
        "zero_eligible",
    ],
)
def test_quorum(live, eligible, basis, threshold, expected):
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
        "all_abstain",
        "at_threshold",
        "below",
        "unanimous_pass",
        "unanimous_fail",
        "exact_boundary",
        "precision_below",
    ],
)
def test_decide(yes, no, quorum_met, threshold, expected):
    assert decide(yes, no, quorum_met, threshold) == expected
