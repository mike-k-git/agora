import uuid
from decimal import Decimal

from app.schemas import RosterRow

# FIXTURE_ROSTER[1] and FIXTURE_ROSTER[2] share the same unit and have equal weight

FIXTURE_ROSTER: list[RosterRow] = [
    RosterRow(
        unit_id=uuid.UUID("13c977ac-9f63-4e6c-97fd-3aa676eb18f3"),
        user_id=uuid.UUID("c384bf75-410c-41cb-bbef-c24a19beea67"),
        weight=Decimal("1.000"),
    ),
    RosterRow(
        unit_id=uuid.UUID("ef63839b-3ba8-45b9-9b37-64d566cc0b34"),
        user_id=uuid.UUID("9faf85cb-8d61-4c0b-b7c6-28381609176b"),
        weight=Decimal("1.000"),
    ),
    RosterRow(
        unit_id=uuid.UUID("ef63839b-3ba8-45b9-9b37-64d566cc0b34"),
        user_id=uuid.UUID("0a4a69eb-39dd-46ed-ab6a-de406c41d07d"),
        weight=Decimal("1.000"),
    ),
    RosterRow(
        unit_id=uuid.UUID("7df56991-7220-4a47-baf8-da63c6c5dfc6"),
        user_id=uuid.UUID("0c163f6b-6fd6-4c86-bc16-52beee240c08"),
        weight=Decimal("0.500"),
    ),
    RosterRow(
        unit_id=uuid.UUID("d5dc1fc6-3eb2-4674-bba4-69a65af63758"),
        user_id=uuid.UUID("6e273b83-040a-4b23-a299-9c7bc53f3245"),
        weight=Decimal("1.000"),
    ),
    RosterRow(
        unit_id=uuid.UUID("eaea96fa-bd28-4817-bd02-34e19e4aa5c7"),
        user_id=uuid.UUID("27cac805-ae38-46da-bb3b-e24f244eebd6"),
        weight=Decimal("1.000"),
    ),
    RosterRow(
        unit_id=uuid.UUID("0b45e371-3d33-447f-a24e-90f9d9bc166b"),
        user_id=uuid.UUID("751e1e21-3117-4f78-9493-6f377ed00241"),
        weight=Decimal("1.000"),
    ),
    RosterRow(
        unit_id=uuid.UUID("be74fa00-40de-4e4a-84ea-3912f8830987"),
        user_id=uuid.UUID("2d8603b1-d9d9-458b-9b09-033fd54639e9"),
        weight=Decimal("2.500"),
    ),
]
