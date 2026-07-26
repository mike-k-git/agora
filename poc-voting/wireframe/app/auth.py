from typing import Any

import jwt
from cryptography.hazmat.primitives.asymmetric.ec import EllipticCurvePublicKey

from app.config import JWT_ALGORITHMS, JWT_LEEWAY


def verify_token(
    token: str, key: EllipticCurvePublicKey, *, audience: str, issuer: str, typ: str
) -> dict[str, Any]:
    claims = jwt.decode(
        token,
        key=key,
        algorithms=JWT_ALGORITHMS,
        issuer=issuer,
        leeway=JWT_LEEWAY,
        options={"require": ["exp", "iss", "aud", "sub"]},
        audience=audience,
    )
    if jwt.get_unverified_header(token).get("typ") != typ:
        raise jwt.InvalidTokenError("unexpected typ")
    return claims
