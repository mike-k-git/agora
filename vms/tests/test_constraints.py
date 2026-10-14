import re
from importlib.metadata import distributions
from pathlib import Path

CONSTRAINTS_PATH = Path(__file__).parent.parent / "constraints.txt"


def normalize_name(name: str) -> str:
    return re.sub("[-_.]+", "-", name).lower()


def test_all_installed_packages_equal_constraints() -> None:
    expected = {
        normalize_name(name): version
        for name, version in (
            line.split("==") for line in CONSTRAINTS_PATH.read_text().splitlines()
        )
    }

    installed = {
        normalize_name(d.name): d.version
        for d in distributions()
        if normalize_name(d.name) not in ["pip", "vms"]
    }
    assert expected == installed
