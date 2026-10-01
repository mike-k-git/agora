import pytest
from pydantic import ValidationError

from app.config import Settings, settings
from app.main import guard_against_same_key
from tests.auth_helpers import ERASURE_PRIVATE_KEY, SERVICE_PRIVATE_KEY, public_key


def test_shared_typ_is_rejected():
    with pytest.raises(
        ValidationError, match="ERASURE_TOKEN__TYP and SERVICE_TOKEN__TYP"
    ):
        _ = Settings.model_validate(
            {"erasure_token": {"typ": settings.service_token.typ}}
        )


def test_same_key_is_rejected():
    with pytest.raises(
        RuntimeError,
        match="ERASURE_TOKEN__PUBLIC_KEY_FILE and SERVICE_TOKEN__PUBLIC_KEY_FILE",
    ):
        guard_against_same_key(
            public_key(SERVICE_PRIVATE_KEY), public_key(SERVICE_PRIVATE_KEY)
        )


def test_different_keys_are_accepted():
    guard_against_same_key(
        public_key(ERASURE_PRIVATE_KEY), public_key(SERVICE_PRIVATE_KEY)
    )
