import asyncio
import pathlib
import shutil
import sys
from pathlib import Path

import pytest

MISSING = [
    t for t in ("bash", "jq", "xxd", "sha256sum", "curl") if shutil.which(t) is None
]

needs_shell = pytest.mark.skipif(
    bool(MISSING), reason=f"verifier.sh needs: {', '.join(MISSING)}"
)

SCRIPT = Path(__file__).parent.parent / "verifier.sh"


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
