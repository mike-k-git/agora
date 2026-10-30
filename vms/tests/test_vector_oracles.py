import shutil

TOOLS = ("bash", "xxd", "sha256sum", "grep", "cast")


def test_the_oracle_tools_are_in_the_image():
    missing = [t for t in TOOLS if shutil.which(t) is None]
    assert missing == []
