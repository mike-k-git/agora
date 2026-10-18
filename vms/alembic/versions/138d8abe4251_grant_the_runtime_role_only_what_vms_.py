"""grant the runtime role only what VMS writes

Revision ID: 138d8abe4251
Revises: 22c26237c613
Create Date: 2026-10-11 10:48:59.916899

"""

import os
from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa

# revision identifiers, used by Alembic.
revision: str = "138d8abe4251"
down_revision: Union[str, Sequence[str], None] = "22c26237c613"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None

TABLES = [
    "motion",
    "ballot_event",
    "roster_commitment",
    "roster_entry",
    "decision",
    "erased_subject",
]

UPDATABLE = {
    "motion": "motion_status",
    "roster_entry": "user_id",
}


def upgrade() -> None:
    """Upgrade schema."""
    role = os.environ.get("APP_DB_USER")
    if not role:
        raise RuntimeError(
            "APP_DB_USER is missing or empty. "
            + "Compose maps VMS_APP_DB_USER into vms-migrate"
        )
    bind = op.get_bind()
    current = bind.execute(sa.text("SELECT current_user")).scalar_one()
    if role == current:
        raise RuntimeError(
            f"Role '{role}' has the same value as owner '{current}'. "
            + f"REVOKE ALL would also remove the owner's own privileges."
        )
    q = bind.dialect.identifier_preparer.quote_identifier(role)
    op.execute(f"REVOKE ALL PRIVILEGES ON ALL TABLES IN SCHEMA public FROM {q}")
    for table in TABLES:
        op.execute(f"GRANT SELECT, INSERT ON {table} TO {q}")
    for table, column in UPDATABLE.items():
        op.execute(f"GRANT UPDATE ({column}) ON {table} TO {q}")
    op.execute(
        f"ALTER DEFAULT PRIVILEGES IN SCHEMA public REVOKE UPDATE ON TABLES FROM {q}"
    )
    op.execute(
        f"ALTER DEFAULT PRIVILEGES IN SCHEMA public "
        + f"GRANT SELECT, INSERT ON TABLES TO {q}"
    )


def downgrade() -> None:
    """Downgrade schema."""
    # The code of 22c26237c613 runs under these grants, and a downgrade that
    # grants UPDATE again gives the runtime credential back its write access.
