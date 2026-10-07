"""Consume private Core-generated vectors against the actual VMS verifier/guards.

Run only in disposable test tooling with the matching public user key and VMS
configuration. This is not imported by the provider and changes no provider file.
It exercises real functions with a fake lock boundary, not real SQL lock waits.
"""

import asyncio
import importlib
import json
import os
import sys
import uuid
from datetime import UTC, datetime
from decimal import Decimal
from types import SimpleNamespace

# Dependencies intentionally live in VMS tooling, not the Core/host Python
# environment. Resolve its actual modules at probe runtime; do not vendor them.
jwt = importlib.import_module("jwt")
api_jwt = importlib.import_module("jwt.api_jwt")
load_pem_public_key = importlib.import_module("cryptography.hazmat.primitives.serialization").load_pem_public_key
fastapi = importlib.import_module("fastapi")
HTTPException, Response = fastapi.HTTPException, fastapi.Response
verify_token = importlib.import_module("app.auth").verify_token
config = importlib.import_module("app.config")
USER_TOKEN_MAX_LIFETIME, settings = config.USER_TOKEN_MAX_LIFETIME, config.settings
Caller = importlib.import_module("app.deps").Caller
MotionStatus = importlib.import_module("app.models").MotionStatus
router = importlib.import_module("app.routers.motion")
BallotCreate = importlib.import_module("app.schemas").BallotCreate


class Clock(datetime):
    seconds = 0.0

    @classmethod
    def now(cls, tz=None):
        return datetime.fromtimestamp(cls.seconds, tz or UTC)


if os.environ.get("VMS_USER_TOKEN_TEST_ONLY") != "true":
    raise RuntimeError("The capability probe requires VMS_USER_TOKEN_TEST_ONLY=true")

vectors = json.load(sys.stdin)
public_key = load_pem_public_key(settings.user_token.public_key_file.read_bytes())


def decode(token):
    return verify_token(
        token, public_key, issuer="core", audience="cast-withdraw",
        typ="voting-user+jwt", max_lifetime=USER_TOKEN_MAX_LIFETIME,
    )


async def main():
    original_jwt_clock = getattr(api_jwt, "datetime")
    original_router_clock = getattr(router, "datetime")
    original_entries, original_lock = router.get_voter_entries, router.lock_motion
    setattr(api_jwt, "datetime", Clock)
    setattr(router, "datetime", Clock)
    verified = guarded = 0
    try:
        for case in vectors["cases"]:
            Clock.seconds = case["issuedMilliseconds"] / 1000
            claims = decode(case["token"])
            assert claims["sub"] == vectors["userId"], case["name"]
            assert claims["exp"] - claims["iat"] <= 300, case["name"]
            assert (claims["exp"] + 30) * 1000 <= case["closesAtMilliseconds"], case["name"]
            if case["nominallyExpired"]:
                assert claims["exp"] < claims["iat"], case["name"]
            verified += 1

            Clock.seconds = case["effectiveDeadlineMilliseconds"] / 1000
            try:
                decode(case["token"])
            except jwt.ExpiredSignatureError:
                verified += 1
            else:
                raise AssertionError(f"{case['name']}: initial verification accepted effective expiry")

            motion_id, unit_id = uuid.uuid4(), uuid.uuid4()
            stored_motion = SimpleNamespace(id=motion_id, motion_status=MotionStatus.open)
            entry = SimpleNamespace(unit_id=unit_id, weight=Decimal("1.0000"))

            async def entries(**_kwargs):
                return {unit_id: entry}

            async def lock(_motion_id=None, _session=None, **_kwargs):
                # The request was authenticated before close. Advance only at
                # the existing post-lock guard to model delayed acquisition.
                Clock.seconds = case["closesAtMilliseconds"] / 1000 + 0.001
                return stored_motion

            setattr(router, "get_voter_entries", entries)
            setattr(router, "lock_motion", lock)
            caller = Caller(user_id=uuid.UUID(vectors["userId"]), exp=datetime.fromtimestamp(claims["exp"], UTC))
            for operation in ("cast", "withdraw"):
                Clock.seconds = case["issuedMilliseconds"] / 1000
                decode(case["token"])
                try:
                    if operation == "cast":
                        await router.cast_ballot(
                            motion_id=motion_id, body=BallotCreate(unit_id=unit_id, choice="yes"),
                            session=None, response=Response(), current_user=caller, motion=stored_motion,
                        )
                    else:
                        await router.withdraw(
                            motion_id=motion_id, unit_id=unit_id, session=None,
                            current_user=caller, motion=stored_motion,
                        )
                except HTTPException as error:
                    assert error.status_code == 401 and error.detail == "invalid_token", case["name"]
                    guarded += 1
                else:
                    raise AssertionError(f"{case['name']}: {operation} passed its expired post-lock guard")
    finally:
        setattr(api_jwt, "datetime", original_jwt_clock)
        setattr(router, "datetime", original_router_clock)
        setattr(router, "get_voter_entries", original_entries)
        setattr(router, "lock_motion", original_lock)
    print(f"Provider compatibility passed: {verified} verifier cases, {guarded} post-lock guards; no database/network operations")


asyncio.run(main())
