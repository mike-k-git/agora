import uuid
from collections.abc import Callable
from datetime import UTC, datetime, timedelta
from typing import cast

import jwt
import pytest
from cryptography.hazmat.primitives.asymmetric.ec import EllipticCurvePublicKey

from app.auth import TimedClaims, verify_token
from app.config import USER_TOKEN_MAX_LIFETIME
from tests.auth_helpers import (
    DEFAULT_EXP_DELTA,
    SERVICE_PRIVATE_KEY,
    USER_PRIVATE_KEY,
    mint,
    public_key,
)


def test_valid_user_token_is_accepted():
    user_id = uuid.uuid4()
    issuer = "core"
    audience = "cast-withdraw"
    typ = "voting-user+jwt"

    token = mint(
        USER_PRIVATE_KEY,
        iss=issuer,
        aud=audience,
        typ=typ,
        sub=user_id,
        iat=True,
    )

    pub_key = public_key(USER_PRIVATE_KEY)

    claims = verify_token(
        token,
        pub_key,
        audience=audience,
        issuer=issuer,
        typ=typ,
        max_lifetime=USER_TOKEN_MAX_LIFETIME,
    )

    assert claims.keys() == {"aud", "exp", "iss", "sub", "iat"}
    assert claims["aud"] == audience
    assert claims["iss"] == issuer
    assert claims["sub"] == str(user_id)


def test_user_token_at_max_lifetime_is_accepted():
    user_id = uuid.uuid4()
    issuer = "core"
    audience = "cast-withdraw"
    typ = "voting-user+jwt"

    token = mint(
        USER_PRIVATE_KEY,
        iss=issuer,
        aud=audience,
        typ=typ,
        sub=user_id,
        iat=True,
        exp_delta=timedelta(seconds=300),
    )

    pub_key = public_key(USER_PRIVATE_KEY)

    claims = verify_token(
        token,
        pub_key,
        audience=audience,
        issuer=issuer,
        typ=typ,
        max_lifetime=USER_TOKEN_MAX_LIFETIME,
    )

    assert claims.keys() == {"aud", "exp", "iss", "sub", "iat"}
    assert claims["aud"] == audience
    assert claims["iss"] == issuer
    assert claims["sub"] == str(user_id)


def test_user_token_whose_exp_precedes_iat_is_accepted():
    user_id = uuid.uuid4()
    issuer = "core"
    audience = "cast-withdraw"
    typ = "voting-user+jwt"

    token = mint(
        USER_PRIVATE_KEY,
        iss=issuer,
        aud=audience,
        typ=typ,
        sub=user_id,
        iat=True,
        exp_delta=timedelta(seconds=-25),
    )

    pub_key = public_key(USER_PRIVATE_KEY)

    claims = verify_token(
        token,
        key=pub_key,
        audience=audience,
        issuer=issuer,
        typ=typ,
        max_lifetime=USER_TOKEN_MAX_LIFETIME,
    )

    timed = cast(TimedClaims, claims)
    assert timed["exp"] < timed["iat"]


def test_user_token_without_iat_is_rejected():
    user_id = uuid.uuid4()
    issuer = "core"
    audience = "cast-withdraw"
    typ = "voting-user+jwt"

    token = mint(
        USER_PRIVATE_KEY, iss=issuer, aud=audience, typ=typ, sub=user_id, iat=False
    )

    pub_key = public_key(USER_PRIVATE_KEY)

    with pytest.raises(jwt.MissingRequiredClaimError):
        _ = verify_token(
            token,
            pub_key,
            audience=audience,
            issuer=issuer,
            typ=typ,
            max_lifetime=USER_TOKEN_MAX_LIFETIME,
        )


def test_user_token_with_expired_max_lifetime_is_rejected():
    user_id = uuid.uuid4()
    issuer = "core"
    audience = "cast-withdraw"
    typ = "voting-user+jwt"

    token = mint(
        USER_PRIVATE_KEY,
        iss=issuer,
        aud=audience,
        typ=typ,
        sub=user_id,
        iat=True,
        exp_delta=timedelta(seconds=301),
    )

    pub_key = public_key(USER_PRIVATE_KEY)

    with pytest.raises(jwt.InvalidTokenError, match="exp - iat exceeds"):
        _ = verify_token(
            token,
            pub_key,
            audience=audience,
            issuer=issuer,
            typ=typ,
            max_lifetime=USER_TOKEN_MAX_LIFETIME,
        )


def test_valid_service_token_is_accepted():
    issuer = "core"
    audience = "open-seal"
    typ = "voting-service+jwt"
    sub = "core"

    token = mint(SERVICE_PRIVATE_KEY, iss=issuer, aud=audience, typ=typ, sub=sub)

    pub_key = public_key(SERVICE_PRIVATE_KEY)

    claims = verify_token(token, pub_key, audience=audience, issuer=issuer, typ=typ)

    assert claims.keys() == {"aud", "exp", "iss", "sub"}
    assert claims["aud"] == audience
    assert claims["iss"] == issuer
    assert claims["sub"] == sub


@pytest.mark.parametrize(
    ("mint_aud", "mint_typ", "mint_key", "aud", "typ", "iss", "sub", "pub_key"),
    [
        (
            "cast-withdraw",
            "voting-user+jwt",
            USER_PRIVATE_KEY,
            "open-seal",
            "voting-user+jwt",
            "core",
            uuid.uuid4(),
            public_key(USER_PRIVATE_KEY),
        ),
        (
            "cast-withdraw",
            "voting-user+jwt",
            USER_PRIVATE_KEY,
            "cast-withdraw",
            "voting-service+jwt",
            "core",
            uuid.uuid4(),
            public_key(USER_PRIVATE_KEY),
        ),
        (
            "cast-withdraw",
            "voting-user+jwt",
            USER_PRIVATE_KEY,
            "cast-withdraw",
            "voting-user+jwt",
            "core",
            uuid.uuid4(),
            public_key(SERVICE_PRIVATE_KEY),
        ),
        (
            "open-seal",
            "voting-service+jwt",
            SERVICE_PRIVATE_KEY,
            "cast-withdraw",
            "voting-service+jwt",
            "core",
            "core",
            public_key(SERVICE_PRIVATE_KEY),
        ),
        (
            "open-seal",
            "voting-service+jwt",
            SERVICE_PRIVATE_KEY,
            "open-seal",
            "voting-user+jwt",
            "core",
            "core",
            public_key(SERVICE_PRIVATE_KEY),
        ),
        (
            "open-seal",
            "voting-service+jwt",
            SERVICE_PRIVATE_KEY,
            "open-seal",
            "voting-service+jwt",
            "core",
            "core",
            public_key(USER_PRIVATE_KEY),
        ),
    ],
    ids=[
        "user-wrong-audience",
        "user-wrong-typ",
        "user-wrong-key",
        "service-wrong-audience",
        "service-wrong-typ",
        "service-wrong-key",
    ],
)
def test_valid_token_is_rejected_under_improper_policy(
    mint_aud: str,
    mint_typ: str,
    mint_key: str,
    aud: str,
    typ: str,
    iss: str,
    sub: str,
    pub_key: EllipticCurvePublicKey,
):
    token = mint(
        mint_key,
        iss=iss,
        aud=mint_aud,
        typ=mint_typ,
        sub=sub,
    )

    with pytest.raises(jwt.InvalidTokenError):
        _ = verify_token(token, pub_key, audience=aud, issuer=iss, typ=typ)


def _mint_alg_none(
    *,
    iss: str,
    aud: str,
    typ: str,
    sub: uuid.UUID | str,
    exp_delta: timedelta = DEFAULT_EXP_DELTA,
) -> str:
    return jwt.encode(
        {
            "iss": iss,
            "aud": aud,
            "sub": str(sub),
            "exp": datetime.now(tz=UTC) + exp_delta,
        },
        "",
        algorithm=None,
        headers={"typ": typ},
    )


def _mint_wrong_typ():
    return jwt.encode(
        {
            "iss": "core",
            "aud": "cast-withdraw",
            "sub": "39029feb-40d6-42e1-b5bd-a7b0593e4d57",
            "exp": datetime.now(tz=UTC) + timedelta(minutes=5),
        },
        USER_PRIVATE_KEY,
        algorithm="ES256",
    )


def _tamper_signature(token: str):
    parts = token.split(".")
    if len(parts) != 3:
        raise ValueError("Inappropriate token value")
    replacer = "b" if parts[2][0] == "a" else "a"
    parts[2] = replacer + parts[2][1:]
    return ".".join(parts)


def _mint_missing(missing: str):
    payload: dict[str, datetime | str] = {}
    if missing != "exp":
        payload["exp"] = datetime.now(tz=UTC) + timedelta(minutes=5)
    if missing != "iss":
        payload["iss"] = "core"
    if missing != "aud":
        payload["aud"] = "cast-withdraw"
    if missing != "sub":
        payload["sub"] = "83289667-6e3c-4c38-bb84-85511d608508"
    return jwt.encode(
        payload, USER_PRIVATE_KEY, algorithm="ES256", headers={"typ": "voting-user+jwt"}
    )


@pytest.mark.parametrize(
    ("make_token", "expected"),
    [
        (
            lambda: _mint_alg_none(
                iss="core",
                aud="cast-withdraw",
                typ="voting-user+jwt",
                sub=uuid.uuid4(),
            ),
            jwt.InvalidAlgorithmError,
        ),
        (
            lambda: mint(
                USER_PRIVATE_KEY,
                iss="core",
                aud="cast-withdraw",
                typ="voting-user+jwt",
                sub=uuid.uuid4(),
                exp_delta=timedelta(minutes=-5),
            ),
            jwt.ExpiredSignatureError,
        ),
        (
            lambda: _tamper_signature(
                mint(
                    USER_PRIVATE_KEY,
                    iss="core",
                    aud="cast-withdraw",
                    typ="voting-user+jwt",
                    sub=uuid.uuid4(),
                )
            ),
            jwt.InvalidSignatureError,
        ),
        (lambda: _mint_missing("exp"), jwt.MissingRequiredClaimError),
        (lambda: _mint_missing("iss"), jwt.MissingRequiredClaimError),
        (lambda: _mint_missing("aud"), jwt.MissingRequiredClaimError),
        (lambda: _mint_missing("sub"), jwt.MissingRequiredClaimError),
        (
            lambda: mint(
                USER_PRIVATE_KEY,
                iss="attacker",
                aud="cast-withdraw",
                typ="voting-user+jwt",
                sub=uuid.uuid4(),
            ),
            jwt.InvalidIssuerError,
        ),
        (
            lambda: _mint_wrong_typ(),
            jwt.InvalidTokenError,
        ),
    ],
    ids=[
        "alg-none",
        "expired",
        "tampered-sig",
        "missing-exp",
        "missing-iss",
        "missing-aud",
        "missing-sub",
        "wrong-issuer",
        "wrong-typ-header",
    ],
)
def test_malformed_token_forgery(
    make_token: Callable[[], str], expected: type[jwt.InvalidTokenError]
):
    with pytest.raises(expected):
        _ = verify_token(
            make_token(),
            public_key(USER_PRIVATE_KEY),
            audience="cast-withdraw",
            issuer="core",
            typ="voting-user+jwt",
        )
