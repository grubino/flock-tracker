"""What Flock Tracker knows about Wave. The Wave worker reads and writes these (app/wave/worker.py).

Nothing here is a foreign key: the worker's database role cannot see the tables they would point to,
and the record of a sent expense has to outlive the expense.
"""
import enum
from datetime import datetime, timezone

from sqlalchemy import Boolean, Column, DateTime, Enum as SQLEnum, Integer, JSON, String, Text
from sqlalchemy.sql import func

from app.database.database import Base
from app.models.expense import ExpenseCategory


def utcnow() -> datetime:
    """UTC without a zone, as these columns keep it."""
    return datetime.now(timezone.utc).replace(tzinfo=None)


class WaveState(enum.Enum):
    QUEUED = "queued"
    SENDING = "sending"
    SENT = "sent"
    FAILED = "failed"        # Wave does not have it
    UNKNOWN = "unknown"      # Wave may or may not have it
    DONE_IN_WAVE = "done_in_wave"  # ticked off by hand


class WaveRecord(Base):
    __tablename__ = "wave_records"

    id = Column(Integer, primary_key=True, index=True)
    # Emptied when the expense is deleted
    expense_id = Column(Integer, nullable=True, unique=True)
    state = Column(SQLEnum(WaveState), nullable=False, index=True)
    # Made before sending. Wave refuses to take the same one twice.
    external_id = Column(String, nullable=False, unique=True)
    # {"request": what is sent to Wave, "facts": what it was built from}
    payload = Column(JSON, nullable=False)
    wave_transaction_id = Column(String, nullable=True)
    error = Column(Text, nullable=True)
    created_by = Column(Integer, nullable=True)
    created_at = Column(DateTime, default=func.now())
    updated_at = Column(DateTime, default=func.now(), onupdate=func.now())
    sent_at = Column(DateTime, nullable=True)


class WaveAccount(Base):
    """A copy of Wave's chart of accounts: paying accounts and expense categories among them."""
    __tablename__ = "wave_accounts"

    id = Column(String, primary_key=True)  # Wave's
    name = Column(String, nullable=False)
    type = Column(String, nullable=False)
    subtype = Column(String, nullable=False)
    currency = Column(String, nullable=True)
    archived = Column(Boolean, nullable=False, default=False)


class WaveCategoryMap(Base):
    __tablename__ = "wave_category_map"

    category = Column(SQLEnum(ExpenseCategory), primary_key=True)
    wave_account_id = Column(String, nullable=False)


class WaveSync(Base):
    """One row, id 1: asking the worker to read Wave's accounts again, and how that went."""
    __tablename__ = "wave_sync"

    id = Column(Integer, primary_key=True)
    requested_at = Column(DateTime, nullable=True)
    finished_at = Column(DateTime, nullable=True)
    error = Column(Text, nullable=True)
