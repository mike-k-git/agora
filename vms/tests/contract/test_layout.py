import pytest
from pydantic import BaseModel, JsonValue, TypeAdapter

from tests.contract.loader import case_files, load_case
from tests.contract.models import Case, TokenTemplate
from tests.contract.paths import FIXTURES
from tests.contract.states import STATES

NOT_OPERATIONS = {"tokens", "vectors"}


def test_fixtures_exist_for_the_served_version():
    assert FIXTURES.is_dir()
    assert case_files()


def test_every_state_has_a_case():
    assert set(STATES) == {load_case(p).state for p in case_files()}


def test_every_case_file_is_collected():
    dirs = [
        d for d in FIXTURES.iterdir() if d.is_dir() and d.name not in NOT_OPERATIONS
    ]
    on_disk = {
        f"{d.name}/{p.name}"
        for d in dirs
        for p in d.iterdir()
        if p.name != "request.json" and not p.name.startswith(".")
    }
    assert on_disk == {f"{p.parent.name}/{p.name}" for p in case_files()}


@pytest.mark.parametrize(("name", "model"), [("case", Case), ("token", TokenTemplate)])
def test_schema_matches_the_model(name: str, model: type[BaseModel]):
    committed = TypeAdapter(dict[str, JsonValue]).validate_json(
        (FIXTURES / f"{name}.schema.json").read_bytes()
    )
    assert committed == model.model_json_schema(), (
        "run `make schemas-vms` from the root of the repository"
    )
