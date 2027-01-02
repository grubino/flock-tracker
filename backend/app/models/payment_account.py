from sqlalchemy import Boolean, Column, Integer, String

from app.database.database import Base


class PaymentAccount(Base):
    """An account farm expenses are paid from."""
    __tablename__ = "payment_accounts"

    id = Column(Integer, primary_key=True, index=True)
    name = Column(String, nullable=False, unique=True)
    wave_account_id = Column(String, nullable=True)  # needed only to send expenses
    # Wave gets this account's transactions from the bank itself, so sending them would count
    # them twice. True unless someone says otherwise, so that nothing is sent by accident.
    imported_by_wave = Column(Boolean, nullable=False, default=True)
    is_default = Column(Boolean, nullable=False, default=False)
    is_active = Column(Boolean, nullable=False, default=True)
