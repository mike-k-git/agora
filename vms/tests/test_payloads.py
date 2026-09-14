from typing import Protocol

import pytest
from pydantic import BaseModel

from app.schemas import (
    BallotReceipt,
    Receipt,
    RosterEntryRead,
    RosterResponse,
    SignedDecision,
    TallyResponse,
)
from tests.payloads import (
    BallotReceiptResponseBody,
    ReceiptResponseBody,
    RosterEntryResponseBody,
    RosterResponseBody,
    SignedDecisionResponseBody,
    TallyResponseBody,
)


class TypedDictClass(Protocol):
    __required_keys__: frozenset[str]
    __optional_keys__: frozenset[str]


PAIRS: list[tuple[type[BaseModel], TypedDictClass]] = [
    (SignedDecision, SignedDecisionResponseBody),
    (Receipt, ReceiptResponseBody),
    (TallyResponse, TallyResponseBody),
    (RosterEntryRead, RosterEntryResponseBody),
    (RosterResponse, RosterResponseBody),
    (BallotReceipt, BallotReceiptResponseBody),
]


@pytest.mark.parametrize(("model", "td"), PAIRS)
def test_response_schemas_and_respective_test_payloads_does_not_conflict(
    model: type[BaseModel],
    td: TypedDictClass,
):

    assert {f.serialization_alias or n for n, f in model.model_fields.items()} == set(
        td.__required_keys__ | td.__optional_keys__
    )
