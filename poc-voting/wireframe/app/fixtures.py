import uuid
from decimal import Decimal

FIXTURE_ROSTER = [
    {
        "unit_id": uuid.UUID("13c977ac-9f63-4e6c-97fd-3aa676eb18f3"),
        "weight": Decimal("1.000"),
        "eligible": True,
        "reason": None,
    },
    {
        "unit_id": uuid.UUID("ef63839b-3ba8-45b9-9b37-64d566cc0b34"),
        "weight": Decimal("1.000"),
        "eligible": True,
        "reason": None,
    },
    {
        "unit_id": uuid.UUID("7df56991-7220-4a47-baf8-da63c6c5dfc6"),
        "weight": Decimal("0.500"),
        "eligible": False,
        "reason": "delinquent",
    },
    {
        "unit_id": uuid.UUID("d5dc1fc6-3eb2-4674-bba4-69a65af63758"),
        "weight": Decimal("1.000"),
        "eligible": True,
        "reason": None,
    },
    {
        "unit_id": uuid.UUID("eaea96fa-bd28-4817-bd02-34e19e4aa5c7"),
        "weight": Decimal("1.000"),
        "eligible": True,
        "reason": None,
    },
    {
        "unit_id": uuid.UUID("0b45e371-3d33-447f-a24e-90f9d9bc166b"),
        "weight": Decimal("1.000"),
        "eligible": True,
        "reason": None,
    },
    {
        "unit_id": uuid.UUID("be74fa00-40de-4e4a-84ea-3912f8830987"),
        "weight": Decimal("2.500"),
        "eligible": True,
        "reason": None,
    },
]
