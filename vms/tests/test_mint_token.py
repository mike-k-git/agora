import subprocess
import sys
from pathlib import Path
from typing import NamedTuple

import jwt
import pytest
from cryptography.hazmat.primitives import serialization as ser
from cryptography.hazmat.primitives.asymmetric import ec

from app.auth import verify_token
from app.config import USER_TOKEN_MAX_LIFETIME
from tests.auth_helpers import public_key

SCRIPT = Path(__file__).parent.parent / "scripts" / "mint_token.py"


def run(*args: str) -> subprocess.CompletedProcess[str]:
    return subprocess.run(
        [sys.executable, str(SCRIPT), *args],
        capture_output=True,
        text=True,
        cwd=SCRIPT.parent.parent,
    )


class KeyFiles(NamedTuple):
    user: Path
    service: Path
    wrong_curve: Path
    empty: Path
    directory: Path
    missing: Path


@pytest.fixture(scope="module")
def key_files(tmp_path_factory: pytest.TempPathFactory) -> KeyFiles:
    d = tmp_path_factory.mktemp("keys")

    user = d / "user_priv.pem"
    user_curve = ec.generate_private_key(ec.SECP256R1())
    _ = user.write_bytes(
        user_curve.private_bytes(
            encoding=ser.Encoding.PEM,
            format=ser.PrivateFormat.PKCS8,
            encryption_algorithm=ser.NoEncryption(),
        )
    )

    service = d / "service_priv.pem"
    service_curve = ec.generate_private_key(ec.SECP256R1())
    _ = service.write_bytes(
        service_curve.private_bytes(
            encoding=ser.Encoding.PEM,
            format=ser.PrivateFormat.PKCS8,
            encryption_algorithm=ser.NoEncryption(),
        )
    )

    wrong_curve = d / "wrong.pem"
    wrong = ec.generate_private_key(ec.SECP384R1())
    _ = wrong_curve.write_bytes(
        wrong.private_bytes(
            encoding=ser.Encoding.PEM,
            format=ser.PrivateFormat.PKCS8,
            encryption_algorithm=ser.NoEncryption(),
        )
    )

    empty = d / "empty.pem"
    _ = empty.touch()

    missing = d / "missing.pem"

    return KeyFiles(
        user=user,
        service=service,
        wrong_curve=wrong_curve,
        empty=empty,
        directory=d,
        missing=missing,
    )


def test_service_token(key_files: KeyFiles):
    r = run("service", "--private-key-file", str(key_files.service))
    claims = jwt.decode(
        r.stdout.strip(),
        public_key(key_files.service.read_text()),
        algorithms=["ES256"],
        audience="open-seal",
    )
    assert claims["iss"] == "core"
    assert claims["sub"] == "core"
    assert jwt.get_unverified_header(r.stdout.strip())["typ"] == "voting-service+jwt"
    assert r.returncode == 0


def test_user_token(key_files: KeyFiles):
    r = run(
        "user",
        "d19ba196-de8c-4b82-a016-be416cbe3345",
        "--private-key-file",
        str(key_files.user),
    )
    assert r.returncode == 0
    claims = jwt.decode(
        r.stdout.strip(),
        public_key(key_files.user.read_text()),
        algorithms=["ES256"],
        audience="cast-withdraw",
    )
    assert claims["iss"] == "core"
    assert claims["sub"] == "d19ba196-de8c-4b82-a016-be416cbe3345"
    assert jwt.get_unverified_header(r.stdout.strip())["typ"] == "voting-user+jwt"


def test_service_erasure_token(key_files: KeyFiles):
    r = run("erasure", "--private-key-file", str(key_files.service))
    claims = jwt.decode(
        r.stdout.strip(),
        public_key(key_files.service.read_text()),
        algorithms=["ES256"],
        audience="account-erasure",
    )
    assert claims["iss"] == "core"
    assert claims["sub"] == "core"
    assert jwt.get_unverified_header(r.stdout.strip())["typ"] == "voting-service+jwt"
    assert r.returncode == 0


# the script does not pick a key by kind
def test_user_token_uses_the_given_key(key_files: KeyFiles):
    r = run(
        "user",
        "638086cc-4b0d-46a5-a69f-a13834ef53d4",
        "--private-key-file",
        str(key_files.service),
    )
    claims = jwt.decode(
        r.stdout.strip(),
        public_key(key_files.service.read_text()),
        algorithms=["ES256"],
        audience="cast-withdraw",
    )
    assert claims["sub"] == "638086cc-4b0d-46a5-a69f-a13834ef53d4"
    assert claims["aud"] == "cast-withdraw"
    assert jwt.get_unverified_header(r.stdout.strip())["typ"] == "voting-user+jwt"
    assert r.returncode == 0


def test_missing_key_file(key_files: KeyFiles):
    r = run(
        "service",
        "--private-key-file",
        str(key_files.missing),
    )
    assert r.returncode == 2
    assert r.stderr.endswith("is not a file\n")


def test_directory_as_key_file(key_files: KeyFiles):
    r = run(
        "service",
        "--private-key-file",
        str(key_files.directory),
    )
    assert r.returncode == 2
    assert r.stderr.endswith("is not a file\n")


def test_key_file_flag_cwd_without_file():
    r = run(
        "service",
        "--private-key-file",
        "",
    )
    assert r.returncode == 2
    assert r.stderr.endswith("is not a file\n")


def test_empty_key_file(key_files: KeyFiles):
    r = run(
        "service",
        "--private-key-file",
        str(key_files.empty),
    )
    assert r.returncode == 2
    assert r.stderr.find("cannot sign ES256:") != -1


def test_wrong_curve(key_files: KeyFiles):
    r = run(
        "service",
        "--private-key-file",
        str(key_files.wrong_curve),
    )
    assert r.returncode == 2
    assert r.stderr.find("cannot sign ES256:") != -1


def test_key_file_flag_without_any_value():
    r = run(
        "service",
        "--private-key-file",
    )
    assert r.returncode == 2
    assert r.stderr.endswith("expected one argument\n")


def test_without_key_file_flag():
    r = run(
        "service",
    )
    assert r.returncode == 2
    assert r.stderr.endswith(
        "the following arguments are required: --private-key-file\n"
    )


def test_user_without_sub(key_files: KeyFiles):
    r = run(
        "user",
        "--private-key-file",
        str(key_files.user),
    )
    assert r.returncode == 2
    assert r.stderr.endswith("error: kind=user requires a sub UUID\n")


def test_service_with_sub(key_files: KeyFiles):
    r = run(
        "service",
        "ffe4ea07-bfa9-41bd-bd75-d9777f9d7d83",
        "--private-key-file",
        str(key_files.service),
    )
    assert r.returncode == 2
    assert r.stderr.endswith("error: kind=service takes no sub\n")


def test_erasure_with_sub(key_files: KeyFiles):
    r = run(
        "erasure",
        "ffe4ea07-bfa9-41bd-bd75-d9777f9d7d83",
        "--private-key-file",
        str(key_files.service),
    )
    assert r.returncode == 2
    assert r.stderr.endswith("error: kind=erasure takes no sub\n")


def test_invalid_kind(key_files: KeyFiles):
    r = run(
        "test",
        "ffe4ea07-bfa9-41bd-bd75-d9777f9d7d83",
        "--private-key-file",
        str(key_files.service),
    )
    assert r.returncode == 2
    assert r.stderr.endswith(
        "invalid choice: 'test' (choose from 'user', 'service', 'erasure')\n"
    )


def test_non_uuid_sub(key_files: KeyFiles):
    r = run(
        "user",
        "non-uuid",
        "--private-key-file",
        str(key_files.user),
    )
    assert r.returncode == 2
    assert r.stderr.endswith("argument sub: invalid UUID value: 'non-uuid'\n")


def test_minted_token_is_verified_by_the_engine(key_files: KeyFiles):
    r = run(
        "user",
        "d19ba196-de8c-4b82-a016-be416cbe3345",
        "--private-key-file",
        str(key_files.user),
    )
    assert r.returncode == 0

    _ = verify_token(
        r.stdout.strip(),
        public_key(key_files.user.read_text()),
        audience="cast-withdraw",
        issuer="core",
        typ="voting-user+jwt",
        max_lifetime=USER_TOKEN_MAX_LIFETIME,
    )
