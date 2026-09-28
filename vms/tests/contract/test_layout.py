from tests.contract.paths import FIXTURES


def test_fixtures_exist_for_the_served_version():
    assert FIXTURES.is_dir()
