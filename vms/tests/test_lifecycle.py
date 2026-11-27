import uuid
from decimal import Decimal
from typing import cast

import pytest
from fastapi import status
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.models import Decision, Outcome
from tests.driver import (
    COOWNER_A,
    COOWNER_B,
    SHARED_UNIT,
    SILENT_UNIT,
    SINGLE_UNIT_C,
    SINGLE_UNIT_D,
    USER_C,
    USER_D,
    Driver,
)
from tests.payloads import (
    ReceiptResponseBody,
    RosterResponseBody,
    TallyResponseBody,
)
from verifier import fold_path, rebuild_leaf


@pytest.mark.usefixtures("chain")
async def test_lifecycle(api: Driver, db_session: AsyncSession):
    motion_id = uuid.uuid4()
    _ = await api.open(motion_id, quorum_threshold=Decimal("0.45"))
    _ = await api.cast(motion_id, user=COOWNER_A, unit=SHARED_UNIT, choice="no")
    _ = await api.cast(motion_id, user=USER_C, unit=SINGLE_UNIT_C, choice="yes")
    _ = await api.cast(motion_id, user=USER_D, unit=SINGLE_UNIT_D, choice="no")
    _ = await api.cast(motion_id, user=COOWNER_B, unit=SHARED_UNIT, choice="yes")
    _ = await api.withdraw(motion_id, user=USER_D, unit=SINGLE_UNIT_D)
    _ = await api.withdraw(motion_id, user=COOWNER_B, unit=SHARED_UNIT)
    _ = await api.cast(motion_id, user=COOWNER_A, unit=SHARED_UNIT, choice="yes")
    _ = await api.seal(motion_id)
    decision = await db_session.scalar(
        select(Decision).where(Decision.motion_id == motion_id)
    )
    assert decision is not None
    assert decision.tally_yes == Decimal("3.5000")
    assert decision.tally_no == Decimal("0.0000")
    assert decision.quorum_met is True
    assert decision.outcome == Outcome.passed
    _ = await api.receipt(motion_id, SINGLE_UNIT_D, expect=status.HTTP_404_NOT_FOUND)
    published_roster = await api.roster(motion_id)
    published_roster_data = cast(RosterResponseBody, published_roster.json())
    published_units = [
        e["unit_id"]
        for e in published_roster_data["entries"]
        if e["unit_id"] == str(SHARED_UNIT)
    ]
    assert len(published_units) == 1
    tally = await api.tally(motion_id)
    tally_data = cast(TallyResponseBody, tally.json())
    assert tally_data.keys() == {
        "motion_id",
        "outcome",
        "tally_yes",
        "tally_no",
        "quorum_met",
        "sealed_root",
        "leaf_count",
        "anchored_tx",
        "sealed_at",
        "signed_decision",
        "roster_root",
        "threshold",
        "quorum_basis",
        "quorum_threshold",
    }
    _ = await api.receipt(motion_id, SILENT_UNIT, expect=status.HTTP_404_NOT_FOUND)
    receipt = await api.receipt(motion_id, SHARED_UNIT)
    receipt_data = cast(ReceiptResponseBody, receipt.json())
    assert receipt_data["choice"] == "yes"
    assert receipt_data["weight"] == "2.5000"
    leaf = rebuild_leaf(receipt_data)
    built = fold_path(
        leaf,
        receipt_data["leaf_index"],
        receipt_data["leaf_count"],
        [bytes.fromhex(p) for p in receipt_data["merkle_path"]],
    ).hex()
    assert built == receipt_data["sealed_root"]
