from pathlib import Path

from app.main import app

CONTRACTS_ROOT = Path(__file__).resolve().parents[3] / "contracts"
FIXTURES = CONTRACTS_ROOT / "vms" / app.version
