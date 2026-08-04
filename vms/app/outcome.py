import uuid
from decimal import Decimal
from typing import Mapping, Protocol, Sequence

from app.merkle import WEIGHT_QUANT, canonical_weight
from app.models import BallotEvent, Choice, Outcome, QuorumBasis


class WeightedUnit(Protocol):
    unit_id: uuid.UUID
    weight: Decimal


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


# numerator is based on get_live_ballots which DISTINCT ON (unit_id),
# so it yields at most one ballot per unit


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
        raise ValueError(f"unknown quorum basis: {basis!r}")

    return numerator >= threshold * denominator


def decide(yes: Decimal, no: Decimal, quorum_met: bool, threshold: Decimal) -> Outcome:
    if not quorum_met:
        return Outcome.no_quorum
    if yes + no == Decimal("0"):
        return Outcome.failed
    if yes >= threshold * (yes + no):
        return Outcome.passed
    return Outcome.failed


def collapse(roster: Sequence[WeightedUnit]) -> dict[uuid.UUID, Decimal]:
    units: dict[uuid.UUID, Decimal] = {}
    for entry in roster:
        if entry.unit_id in units and canonical_weight(
            entry.weight
        ) != canonical_weight(units[entry.unit_id]):
            raise ValueError(f"weight mismatch: {entry.unit_id!r}")
        units[entry.unit_id] = entry.weight.quantize(WEIGHT_QUANT)
    return units
