import uuid
from collections.abc import Iterable, Mapping, Sequence
from decimal import Decimal
from typing import assert_never

from app.merkle import DECIMAL_QUANT, canonical_weight
from app.models import BallotEvent, Choice, Outcome, QuorumBasis


def tally(live: Sequence[BallotEvent]) -> tuple[Decimal, Decimal]:
    yes = no = Decimal("0")
    for event in live:
        if event.choice == Choice.yes:
            yes += event.weight
        elif event.choice == Choice.no:
            no += event.weight
        else:
            raise ValueError(f"unexpected choice in live tally: {event.choice!r}")

    return yes, no


# the numerator comes from get_live_ballots, which is DISTINCT ON (unit_id).
# get_live_ballots therefore yields one ballot for each unit, at most.


def quorum(
    live: Sequence[BallotEvent],
    collapsed_units: Mapping[uuid.UUID, Decimal],
    basis: QuorumBasis,
    threshold: Decimal,
) -> bool:
    if not collapsed_units:
        return False

    if basis == QuorumBasis.headcount:
        numerator = len(live)
        denominator = len(collapsed_units)
    elif basis == QuorumBasis.weight:
        numerator = sum(e.weight for e in live)
        denominator = sum(collapsed_units.values())
    else:
        assert_never(basis)

    return numerator >= threshold * denominator


def decide(yes: Decimal, no: Decimal, quorum_met: bool, threshold: Decimal) -> Outcome:
    if not quorum_met:
        return Outcome.no_quorum
    if yes + no == Decimal("0"):
        return Outcome.failed
    if yes >= threshold * (yes + no):
        return Outcome.passed
    return Outcome.failed


def collapse(roster: Iterable[tuple[uuid.UUID, Decimal]]) -> dict[uuid.UUID, Decimal]:
    units: dict[uuid.UUID, Decimal] = {}
    for unit_id, weight in roster:
        if unit_id in units and canonical_weight(weight) != canonical_weight(
            units[unit_id]
        ):
            raise ValueError(f"weight mismatch: {unit_id!r}")
        units[unit_id] = weight.quantize(DECIMAL_QUANT)
    return units
