from datetime import timedelta
from typing import Any

import jwt
from cryptography.hazmat.primitives.asymmetric.ec import EllipticCurvePublicKey

from app.config import JWT_ALGORITHMS, JWT_LEEWAY


def verify_token(
    token: str,
    key: EllipticCurvePublicKey,
    *,
    audience: str,
    issuer: str,
    typ: str,
    max_lifetime: timedelta | None = None,
) -> dict[str, Any]:
    require = ["exp", "iss", "aud", "sub"]
    if max_lifetime is not None:
        require.append("iat")
    claims = jwt.decode(
        token,
        key=key,
        algorithms=JWT_ALGORITHMS,
        issuer=issuer,
        leeway=JWT_LEEWAY,
        options={"require": require},
        audience=audience,
    )
    if jwt.get_unverified_header(token).get("typ") != typ:
        raise jwt.InvalidTokenError("unexpected typ")
    if (
        max_lifetime is not None
        and claims["exp"] - claims["iat"] > max_lifetime.total_seconds()
    ):
        raise jwt.InvalidTokenError(
            f"exp - iat exceeds {max_lifetime.total_seconds()} seconds"
        )
    return claims
