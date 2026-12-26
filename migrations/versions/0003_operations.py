"""Snapshot payment deadlines and track prepared portions per stall."""
import sqlalchemy as sa
from alembic import op

revision = "0003"
down_revision = "0002"


def upgrade():
    op.add_column("menu_item", sa.Column("prepared_qty", sa.Integer(), server_default="0"))
    op.add_column("order_main", sa.Column("expires_at", sa.DateTime()))


def downgrade():
    op.drop_column("order_main", "expires_at")
    op.drop_column("menu_item", "prepared_qty")
