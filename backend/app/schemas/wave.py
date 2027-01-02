from typing import Dict, List, Optional

from pydantic import BaseModel, Field

from app.models.expense import ExpenseCategory


class PaymentAccountBase(BaseModel):
    name: str = Field(..., min_length=1, max_length=80)
    wave_account_id: Optional[str] = None
    imported_by_wave: bool = True
    is_default: bool = False
    is_active: bool = True


class PaymentAccountResponse(PaymentAccountBase):
    id: int

    class Config:
        from_attributes = True


class CategoryMapUpdate(BaseModel):
    # A category set to null is unmapped; one left out is not touched
    categories: Dict[ExpenseCategory, Optional[str]]


class SendItem(BaseModel):
    expense_id: int
    fingerprint: str


class SendRequest(BaseModel):
    items: List[SendItem] = Field(..., min_length=1, max_length=200)


class MarkRequest(BaseModel):
    expense_id: int
