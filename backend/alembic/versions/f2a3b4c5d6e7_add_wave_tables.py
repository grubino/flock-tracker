"""add payment accounts and Wave tables

Revision ID: f2a3b4c5d6e7
Revises: e1f2a3b4c5d6
Create Date: 2027-01-01
"""
from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa

revision: str = 'f2a3b4c5d6e7'
down_revision: Union[str, None] = 'e1f2a3b4c5d6'
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None

STATES = ('QUEUED', 'SENDING', 'SENT', 'FAILED', 'UNKNOWN', 'DONE_IN_WAVE')
CATEGORIES = ('FEED', 'SEED', 'MEDICATION', 'VETERINARY', 'INFRASTRUCTURE', 'EQUIPMENT',
              'SUPPLIES', 'UTILITIES', 'LABOR', 'MAINTENANCE', 'TAX', 'OTHER')


def upgrade() -> None:
    # The server creates missing tables when it starts, so some of these may exist already.
    # It never adds a column, which is what this migration is really needed for.
    existing = sa.inspect(op.get_bind())

    if not existing.has_table('payment_accounts'):
        op.create_table(
            'payment_accounts',
            sa.Column('id', sa.Integer(), primary_key=True),
            sa.Column('name', sa.String(), nullable=False, unique=True),
            sa.Column('wave_account_id', sa.String(), nullable=True),
            sa.Column('imported_by_wave', sa.Boolean(), nullable=False),
            sa.Column('is_default', sa.Boolean(), nullable=False),
            sa.Column('is_active', sa.Boolean(), nullable=False),
        )
        op.create_index('ix_payment_accounts_id', 'payment_accounts', ['id'])

    if 'payment_account_id' not in [c['name'] for c in existing.get_columns('expenses')]:
        with op.batch_alter_table('expenses') as expenses:
            expenses.add_column(sa.Column('payment_account_id', sa.Integer(), nullable=True))
            expenses.create_foreign_key(
                'fk_expenses_payment_account', 'payment_accounts', ['payment_account_id'], ['id'])

    if not existing.has_table('wave_records'):
        op.create_table(
            'wave_records',
            sa.Column('id', sa.Integer(), primary_key=True),
            sa.Column('expense_id', sa.Integer(), nullable=True, unique=True),
            sa.Column('state', sa.Enum(*STATES, name='wavestate'), nullable=False),
            sa.Column('external_id', sa.String(), nullable=False, unique=True),
            sa.Column('payload', sa.JSON(), nullable=False),
            sa.Column('wave_transaction_id', sa.String(), nullable=True),
            sa.Column('error', sa.Text(), nullable=True),
            sa.Column('created_by', sa.Integer(), nullable=True),
            sa.Column('created_at', sa.DateTime(), nullable=True),
            sa.Column('updated_at', sa.DateTime(), nullable=True),
            sa.Column('sent_at', sa.DateTime(), nullable=True),
        )
        op.create_index('ix_wave_records_id', 'wave_records', ['id'])
        op.create_index('ix_wave_records_state', 'wave_records', ['state'])

    if not existing.has_table('wave_accounts'):
        op.create_table(
            'wave_accounts',
            sa.Column('id', sa.String(), primary_key=True),
            sa.Column('name', sa.String(), nullable=False),
            sa.Column('type', sa.String(), nullable=False),
            sa.Column('subtype', sa.String(), nullable=False),
            sa.Column('currency', sa.String(), nullable=True),
            sa.Column('archived', sa.Boolean(), nullable=False),
        )

    if not existing.has_table('wave_category_map'):
        # The type came with the expenses table; on PostgreSQL it must not be made again
        category = sa.Enum(*CATEGORIES, name='expensecategory').with_variant(
            sa.dialects.postgresql.ENUM(*CATEGORIES, name='expensecategory', create_type=False),
            'postgresql')
        op.create_table(
            'wave_category_map',
            sa.Column('category', category, primary_key=True),
            sa.Column('wave_account_id', sa.String(), nullable=False),
        )

    if not existing.has_table('wave_sync'):
        op.create_table(
            'wave_sync',
            sa.Column('id', sa.Integer(), primary_key=True),
            sa.Column('requested_at', sa.DateTime(), nullable=True),
            sa.Column('finished_at', sa.DateTime(), nullable=True),
            sa.Column('error', sa.Text(), nullable=True),
        )


def downgrade() -> None:
    for table in ('wave_sync', 'wave_category_map', 'wave_accounts', 'wave_records'):
        op.drop_table(table)
    sa.Enum(name='wavestate').drop(op.get_bind(), checkfirst=True)
    with op.batch_alter_table('expenses') as expenses:
        expenses.drop_constraint('fk_expenses_payment_account', type_='foreignkey')
        expenses.drop_column('payment_account_id')
    op.drop_table('payment_accounts')
