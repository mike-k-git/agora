import uuid
from datetime import UTC, datetime, timedelta

import jwt
from cryptography.hazmat.primitives.asymmetric.ec import EllipticCurvePublicKey
from cryptography.hazmat.primitives.serialization import load_pem_private_key

USER_PRIVATE_KEY = """
-----BEGIN EC PRIVATE KEY-----
MHcCAQEEICxuTIMkDFXPVeOuzxx5Tw97t4pTd/1rvGeeWRGMUkHjoAoGCCqGSM49
AwEHoUQDQgAE1ot9+qb99z1LYqOddnvj7OkSiQ46+dokUKzRaucJIB0cmHIaK60A
WVWeoLuYda9pHupSMiYAInOJiuIjG3lypg==
-----END EC PRIVATE KEY-----
"""

SERVICE_PRIVATE_KEY = """
-----BEGIN EC PRIVATE KEY-----
MHcCAQEEIFvvtd3sPjIJwOy6LWLdW5GKsl6cPjFzvAPiTXOCr2gsoAoGCCqGSM49
AwEHoUQDQgAEHvkHE8ME8eskkxfCoXfVumkhlQSX03i8JJF2eXVRexPv+FYkmSxx
omUxQ6qcdvxXfmI+tfzfcgSqXSWTw8+ewA==
-----END EC PRIVATE KEY-----
"""

ERASURE_PRIVATE_KEY = """
-----BEGIN EC PRIVATE KEY-----
MHcCAQEEIHS8vpl9uVkNbr4qxEjCG5kFqYHoe36M+mVB0Q8V85/coAoGCCqGSM49
AwEHoUQDQgAEQNgGGNVnXI4LQ02dcJoxzRGDcPBgfqJIHkoE4dUEDex5zgQ4mJzp
iRGupxH7vBWY7p7kkXq1yK156NdFXLNz7Q==
-----END EC PRIVATE KEY-----
"""


# sub is a uuid | str union because the service sub is the plain string "core"

DEFAULT_EXP_DELTA = timedelta(minutes=4)


def mint(
    private_pem: str,
    *,
    iss: str,
    aud: str,
    typ: str,
    sub: uuid.UUID | str,
    exp_delta: timedelta = DEFAULT_EXP_DELTA,  # under USER_TOKEN_MAX_LIFETIME
    iat: bool = False,
) -> str:
    now = datetime.now(tz=UTC)
    payload = {
        "iss": iss,
        "aud": aud,
        "sub": str(sub),
        "exp": now + exp_delta,
    }
    if iat:
        payload["iat"] = now
    return jwt.encode(
        payload,
        private_pem,
        algorithm="ES256",
        headers={"typ": typ},
    )


def public_key(private_pem: str) -> EllipticCurvePublicKey:
    key = load_pem_private_key(private_pem.encode(), password=None).public_key()
    assert isinstance(key, EllipticCurvePublicKey)
    return key


def bearer(token: str) -> dict[str, str]:
    return {"Authorization": f"Bearer {token}"}


def user_token(
    sub: uuid.UUID | str,
    exp_delta: timedelta = DEFAULT_EXP_DELTA,
    private_pem: str | None = None,
) -> str:
    return mint(
        USER_PRIVATE_KEY if private_pem is None else private_pem,
        iss="core",
        aud="cast-withdraw",
        typ="voting-user+jwt",
        sub=sub,
        exp_delta=exp_delta,
        iat=True,
    )


def service_token(private_pem: str | None = None) -> str:
    return mint(
        SERVICE_PRIVATE_KEY if private_pem is None else private_pem,
        iss="core",
        aud="open-seal",
        typ="voting-service+jwt",
        sub="core",
    )


def erasure_token(private_pem: str | None = None) -> str:
    return mint(
        ERASURE_PRIVATE_KEY if private_pem is None else private_pem,
        iss="core",
        aud="account-erasure",
        typ="voting-erasure+jwt",
        sub="core",
    )
