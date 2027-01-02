from typing import List

from fastapi import APIRouter, Depends
from sqlalchemy.orm import Session

from app.database.database import get_db
from app.models.payment_account import PaymentAccount
from app.schemas.wave import PaymentAccountResponse

router = APIRouter(prefix="/payment-accounts", tags=["payment accounts"])


@router.get("", response_model=List[PaymentAccountResponse])
def list_payment_accounts(db: Session = Depends(get_db)):
    """The accounts an expense can be paid from. They are managed on the Wave page."""
    return db.query(PaymentAccount).filter(PaymentAccount.is_active).order_by(PaymentAccount.name).all()
