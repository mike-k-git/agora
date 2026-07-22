import uuid
from decimal import Decimal
from typing import Protocol, Sequence

from app.merkle import WEIGHT_QUANT, canonical_weight
from app.models import BallotEvent, Choice, Outcome, QuorumBasis


class WeightedUnit(Protocol):
    unit_id: uuid.UUID
    weight: Decimal


def tally(live: list[BallotEvent]) -> tuple[Decimal, Decimal, Decimal]:
    yes = no = abstain = Decimal("0")
    for event in live:
        if event.choice == Choice.yes:
            yes += event.weight
        elif event.choice == Choice.no:
            no += event.weight
        else:
            raise ValueError(f"unexpected choice in live tally: {event.choice!r}")

    return yes, no, abstain


def quorum(
    live: list[BallotEvent],
    eligible: list[WeightedUnit],
    basis: QuorumBasis,
    threshold: Decimal,
) -> bool:
    if not eligible:
        return False
    if basis == QuorumBasis.headcount:
        denominator = len(eligible)
        numerator = len(live)
    elif basis == QuorumBasis.weight:
        denominator = sum(e.weight for e in eligible)
        numerator = sum(e.weight for e in live)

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
