from typing import cast

from app.main import app
from tests.payloads import OpenAPISchema


def test_openapi_names_two_security_schemes_by_route():
    schema = cast(OpenAPISchema, cast(object, app.openapi()))
    securitySchemes = schema["components"]["securitySchemes"]
    assert len(securitySchemes) == 2
    assert "UserToken" in securitySchemes
    assert "ServiceToken" in securitySchemes
    assert securitySchemes["UserToken"]["bearerFormat"] == "JWT"
    assert securitySchemes["ServiceToken"]["bearerFormat"] == "JWT"

    assert (
        schema["paths"]["/motions/{motion_id}/ballots"]["post"]["security"][0][
            "UserToken"
        ]
        == []
    )
    assert schema["paths"]["/motions/open"]["post"]["security"][0]["ServiceToken"] == []
    assert (
        schema["paths"]["/internal/v1/account-erasures/{event_id}"]["put"]["security"][
            0
        ]["ServiceToken"]
        == []
    )
