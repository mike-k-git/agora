import asyncio
import os
import pathlib
import shutil
import subprocess
import sys
from pathlib import Path

import pytest
from sqlalchemy import make_url

MISSING = [
    t for t in ("bash", "jq", "xxd", "sha256sum", "curl") if shutil.which(t) is None
]

needs_shell = pytest.mark.skipif(
    bool(MISSING), reason=f"verifier.sh needs: {', '.join(MISSING)}"
)

VMS_ROOT = Path(__file__).parent.parent
SCRIPT = VMS_ROOT / "verifier.sh"


async def run_shell_verifier(receipt_json: str, *args: str) -> tuple[bytes, bytes, int]:

    proc = await asyncio.create_subprocess_exec(
        "bash",
        str(SCRIPT),
        receipt_json,
        *args,
        stdout=asyncio.subprocess.PIPE,
        stderr=asyncio.subprocess.PIPE,
    )

    out, err = await proc.communicate()
    assert proc.returncode is not None
    return out, err, proc.returncode


VERIFIER = Path(__file__).parent.parent / "verifier.py"


async def run_python_verifier(
    receipt_json: str, tmp_path: pathlib.Path, *args: str
) -> tuple[bytes, bytes, int]:
    d = tmp_path / "receipt"
    d.mkdir(exist_ok=True)
    p = d / "receipt.json"
    _ = p.write_text(receipt_json, encoding="utf-8")
    proc = await asyncio.create_subprocess_exec(
        sys.executable,
        str(VERIFIER),
        str(p),
        *args,
        stdout=asyncio.subprocess.PIPE,
        stderr=asyncio.subprocess.PIPE,
        cwd=VERIFIER.parent,
    )

    out, err = await proc.communicate()
    assert proc.returncode is not None
    return out, err, proc.returncode


def run_alembic(*args: str, app_db_user: str) -> None:
    env = os.environ.copy()
    env["APP_DB_USER"] = app_db_user
    env["DATABASE_URL"] = os.environ["TEST_DATABASE_URL"]
    database = make_url(env["DATABASE_URL"]).database
    if not (database or "").endswith("_test"):
        raise RuntimeError(
            "refusing to run destructive schema setup against a non-test database"
        )
    result = subprocess.run(
        [sys.executable, "-m", "alembic", *args],
        cwd=VMS_ROOT,
        env=env,
        capture_output=True,
        text=True,
    )
    stderr_last_line = (
        [
            line
            for line in result.stderr.splitlines()
            if not line.startswith("(Background")
        ]
        or [""]
    )[-1]
    assert result.returncode == 0, (
        f"failed to run alembic {' '.join(args)}. Error: "
        f"{stderr_last_line}.\n{result.stderr}"
    )
