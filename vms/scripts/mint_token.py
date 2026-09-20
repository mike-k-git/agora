#!/usr/bin/env python3
"""Mint a user, service, or erasure token for manual testing against a running vms.

Reuses tests/auth_helpers.py's claim construction, the same iss/aud/typ the
running engine verifies (see .env.example).

The `vms/README.md`'s "Minting a token by hand" section contains the commands to
generate all three kinds of tokens inside a container.
"""

import argparse
import sys
import uuid
from pathlib import Path
from typing import cast

import jwt

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

from tests.auth_helpers import erasure_token, service_token, user_token


def key_file(value: str) -> Path:
    path = Path(value)
    if not path.is_file():
        raise argparse.ArgumentTypeError(f"'{value}' is not a file")

    try:
        pem = path.read_text()
    except OSError as exc:
        raise argparse.ArgumentTypeError(f"'{value}' cannot be read: {exc}") from exc

    try:
        _ = jwt.encode({}, pem, algorithm="ES256")
    except Exception as exc:
        raise argparse.ArgumentTypeError(f"'{value}' cannot sign ES256: {exc}") from exc

    return path


def main() -> None:
    parser = argparse.ArgumentParser(
        description="Mint a VMS auth token",
        epilog="The token is valid for four minutes.",
    )
    _ = parser.add_argument("kind", choices=["user", "service", "erasure"])
    _ = parser.add_argument(
        "sub", nargs="?", type=uuid.UUID, help="required for kind=user"
    )
    _ = parser.add_argument(
        "--private-key-file",
        type=key_file,
        required=True,
        help="PEM file",
    )
    args = parser.parse_args()
    kind = cast(str, args.kind)
    sub = cast("uuid.UUID | None", args.sub)
    private_key_file = cast("Path", args.private_key_file)

    key_pem = private_key_file.read_text()

    if kind == "user":
        if sub is None:
            parser.error("kind=user requires a sub UUID")
        print(user_token(sub, private_pem=key_pem))
    elif kind == "service":
        if sub is not None:
            parser.error("kind=service takes no sub")
        print(service_token(private_pem=key_pem))
    else:
        if sub is not None:
            parser.error("kind=erasure takes no sub")
        print(erasure_token(private_pem=key_pem))


if __name__ == "__main__":
    main()
