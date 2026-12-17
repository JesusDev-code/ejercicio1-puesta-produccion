"""dispositivos

Revision ID: 0009
Revises: 0008
Create Date: 2026-12-17 13:00:00.000000

"""

from collections.abc import Sequence

import sqlalchemy as sa

from alembic import op

# revision identifiers, used by Alembic.
revision: str = "0009"
down_revision: str | Sequence[str] | None = "0008"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    """Upgrade schema."""
    op.create_table(
        "dispositivos",
        sa.Column("id", sa.Integer(), nullable=False),
        sa.Column("usuario_id", sa.Integer(), nullable=True),
        sa.Column("hash_token", sa.String(length=64), nullable=False),
        sa.Column("arn", sa.String(length=512), nullable=False),
        sa.Column("creado_en", sa.DateTime(timezone=True), nullable=False),
        sa.Column("usado_en", sa.DateTime(timezone=True), nullable=False),
        sa.ForeignKeyConstraint(
            ["usuario_id"], ["usuarios.id"], name=op.f("fk_dispositivos_usuario_id_usuarios")
        ),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_dispositivos")),
    )
    with op.batch_alter_table("dispositivos", schema=None) as batch_op:
        batch_op.create_index(batch_op.f("ix_dispositivos_usuario_id"), ["usuario_id"])
        batch_op.create_index(batch_op.f("ix_dispositivos_hash_token"), ["hash_token"], unique=True)

    with op.batch_alter_table("tokens_refresco", schema=None) as batch_op:
        batch_op.add_column(sa.Column("hash_intento", sa.String(length=64), nullable=True))


def downgrade() -> None:
    """Downgrade schema."""
    with op.batch_alter_table("tokens_refresco", schema=None) as batch_op:
        batch_op.drop_column("hash_intento")

    with op.batch_alter_table("dispositivos", schema=None) as batch_op:
        batch_op.drop_index(batch_op.f("ix_dispositivos_hash_token"))
        batch_op.drop_index(batch_op.f("ix_dispositivos_usuario_id"))
    op.drop_table("dispositivos")
