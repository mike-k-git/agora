from tests.contract.paths import FIXTURES
from tests.contract.states import STATES


def test_fixtures_exist_for_the_served_version():
    assert FIXTURES.is_dir()
    assert case_files()


def test_every_state_has_a_case():
    assert set(STATES) == {load_case(p).state for p in case_files()}
