import json
import logging
import subprocess
import sys
import types
from typing import cast

import pytest

from app.log import JsonFormatter
from tests.shell import VMS_ROOT


def record(
    level: int,
    msg: str,
    args: tuple[object, ...] = (),
    exc_info: tuple[type[BaseException], BaseException, types.TracebackType]
    | None = None,
) -> logging.LogRecord:
    return logging.LogRecord(
        name="app.lifecycle",
        level=level,
        pathname="/",
        lineno=1,
        msg=msg,
        args=args,
        exc_info=exc_info,
    )


def parse(out: str) -> dict[str, str]:
    return cast(dict[str, str], json.loads(out))


def boom() -> tuple[type[BaseException], BaseException, types.TracebackType]:
    try:
        raise ValueError("boom")
    except ValueError:
        info = sys.exc_info()
        assert info[0] is not None
        return info


def test_record_is_one_json_object():
    formatter = JsonFormatter()
    out = formatter.format(record(logging.INFO, "motion %s opened", (42,)))
    assert parse(out) == {
        "level": "INFO",
        "msg": "motion 42 opened",
        "logger": "app.lifecycle",
    }


@pytest.mark.parametrize(
    ("level", "name"),
    [(logging.WARNING, "WARNING"), (logging.CRITICAL, "CRITICAL")],
    ids=["WARNING", "CRITICAL"],
)
def test_level_is_the_python_name(level: int, name: str):
    formatter = JsonFormatter()
    rec = record(level, "motion %s opened", (42,))
    out = formatter.format(rec)
    assert parse(out)["level"] == name


def test_exception_goes_into_err():
    logger = JsonFormatter()
    out = parse(
        logger.format(record(logging.ERROR, "anchoring failed", exc_info=boom()))
    )
    assert out["msg"] == "anchoring failed"
    assert out["err"].startswith("Traceback (most recent call last):")
    assert out["err"].endswith("ValueError: boom")


def test_exc_info_false_writes_no_err(caplog: pytest.LogCaptureFixture):
    logging.getLogger("app.lifecycle").error("task destroyed", exc_info=False)
    logger = JsonFormatter()
    out = parse(logger.format(caplog.records[-1]))
    assert "err" not in out


def test_newline_stays_on_one_line():
    logger = JsonFormatter()
    formatted = logger.format(
        record(logging.ERROR, "Exception in ASGI application\n", exc_info=boom())
    )
    assert "\n" not in formatted
    out = parse(formatted)
    assert out["msg"] == "Exception in ASGI application\n"
    assert out["err"].endswith("ValueError: boom")


SCRIPT = """
import json
import logging
from logging.config import dictConfig
from pathlib import Path

third = logging.getLogger("asyncio")
dictConfig(json.loads(Path("app/log_config.json").read_text()))
logging.getLogger("app.lifecycle").info("motion %s opened", 42)
logging.getLogger("uvicorn.error").info("Started server process [%d]", 1)
third.warning("third party warning")
third.info("third party info")
try:
    raise ValueError("boom")
except ValueError:
    logging.getLogger("app.lifecycle").exception("anchoring failed")
"""


def test_config_writes_one_json_line_per_record():
    result = subprocess.run(
        [sys.executable, "-c", SCRIPT], cwd=VMS_ROOT, capture_output=True, text=True
    )
    assert result.returncode == 0
    lines = [parse(line) for line in result.stderr.splitlines()]
    assert [(line["logger"], line["level"]) for line in lines] == [
        ("app.lifecycle", "INFO"),
        ("uvicorn.error", "INFO"),
        ("asyncio", "WARNING"),
        ("app.lifecycle", "ERROR"),
    ]
    assert lines[-1]["err"].endswith("ValueError: boom")
