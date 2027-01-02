"""The Wave page: what to send, what to match by hand, and what went wrong.

Nothing here talks to Wave. Sending means marking a record as queued; the Wave worker does the rest.
For admins, and not reachable through the tunnel.
"""
import uuid
from datetime import datetime
from typing import List

from fastapi import APIRouter, Depends, HTTPException
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from app.config import settings
from app.database.database import get_db
from app.models.expense import Expense, ExpenseCategory
from app.models.payment_account import PaymentAccount
from app.models.user import User
from app.models.wave import WaveAccount, WaveCategoryMap, WaveRecord, WaveState, WaveSync, utcnow
from app.schemas.wave import (
    CategoryMapUpdate, MarkRequest, PaymentAccountBase, PaymentAccountResponse, SendRequest,
)
from app.services import wave
from app.services.auth import require_admin


def require_wave_enabled():
    if not settings.wave_enabled:
        raise HTTPException(status_code=404, detail="Not Found")


router = APIRouter(prefix="/wave", tags=["wave"], dependencies=[Depends(require_admin), Depends(require_wave_enabled)])

RECENT_DONE = 20


def wave_accounts(db: Session) -> dict:
    return {a.id: a for a in db.query(WaveAccount).filter(WaveAccount.archived.is_(False))}


def row(record, expense, mapping, names) -> dict:
    """One line of the page. An expense that was deleted is described by what was sent."""
    result = {"expense_id": None, "record_id": None, "state": None, "error": None, "problems": [],
              "fingerprint": None}
    if record:
        result.update(record_id=record.id, state=record.state.value, error=record.error)
    if expense:
        request, facts = wave.request_for(expense, mapping), wave.facts(expense)
        account = expense.payment_account
        result.update(expense_id=expense.id, fingerprint=wave.fingerprint(expense, mapping),
                      paid_from=account.name if account else None)
    else:
        request, facts = record.payload["request"], record.payload["facts"]
        result.update(paid_from=None)
    categories = list(wave.category_totals(expense)) if expense else []
    lines = [
        {
            "category": categories[number].value if expense else None,
            "wave_category": names.get(line["accountId"]),
            "amount": line["amount"],
        }
        for number, line in enumerate(request["lineItems"])
    ]
    result.update(date=request["date"], description=request["description"], amount=facts["amount"], lines=lines)
    return result


@router.get("/overview")
def overview(db: Session = Depends(get_db)):
    """Every expense from the start date on, sorted into what has to happen to it."""
    sections = {"to_send": [], "match": [], "sending": [], "attention": [], "done": []}
    if not settings.wave_start_date:
        return {**sections, "start_date": None, "done_count": 0}

    mapping = wave.category_mapping(db)
    accounts = wave_accounts(db)
    names = {a.id: a.name for a in db.query(WaveAccount)}
    records = db.query(WaveRecord).all()
    by_expense = {r.expense_id: r for r in records if r.expense_id is not None}

    # Anything with a record is looked at however it is dated now
    start = settings.wave_start_date.isoformat()
    expenses = wave.expenses_query(db).order_by(Expense.expense_date.desc(), Expense.id.desc()).all()
    done = []
    for expense in expenses:
        record = by_expense.get(expense.id)
        if record is None:
            if wave.calendar_day(expense.expense_date) < start:
                continue
            found = wave.problems(expense, mapping, accounts)
            entry = row(None, expense, mapping, names)
            if found:
                sections["attention"].append({**entry, "kind": "incomplete", "problems": found})
            elif expense.payment_account.imported_by_wave:
                sections["match"].append(entry)
            else:
                sections["to_send"].append(entry)
            continue

        entry = row(record, expense, mapping, names)
        if record.state in (WaveState.QUEUED, WaveState.SENDING):
            sections["sending"].append(entry)
        elif record.state == WaveState.FAILED:
            sections["attention"].append(
                {**entry, "kind": "failed", "problems": wave.problems(expense, mapping, accounts)})
        elif record.state == WaveState.UNKNOWN:
            sections["attention"].append({**entry, "kind": "unknown"})
        elif wave.facts(expense) != record.payload["facts"]:
            sections["attention"].append({**entry, "kind": "changed", "sent": record.payload["facts"]})
        else:
            done.append((record, entry))

    # Deleted here, still in Wave
    for record in records:
        if record.expense_id is None:
            kind = "unknown" if record.state == WaveState.UNKNOWN else "deleted"
            if record.state == WaveState.SENDING:
                sections["sending"].append(row(record, None, mapping, names))
            else:
                sections["attention"].append({**row(record, None, mapping, names), "kind": kind})

    done.sort(key=lambda pair: (pair[0].updated_at or datetime.min, pair[0].id), reverse=True)
    sections["done"] = [entry for _, entry in done[:RECENT_DONE]]
    return {**sections, "start_date": start, "done_count": len(done)}


def new_record(db, expense, mapping, state, user) -> WaveRecord:
    external_id = str(uuid.uuid4())
    record = WaveRecord(
        expense_id=expense.id, state=state, external_id=external_id, created_by=user.id,
        payload={"request": wave.request_for(expense, mapping, external_id), "facts": wave.facts(expense)},
    )
    db.add(record)
    return record


def change(db: Session, record_id: int, states, values) -> bool:
    """Change a record only if it is still in one of `states`, whoever else is looking at it."""
    count = db.query(WaveRecord).filter(WaveRecord.id == record_id, WaveRecord.state.in_(states)).update(
        {**values, WaveRecord.updated_at: utcnow()}, synchronize_session=False)
    db.commit()
    return count == 1


@router.post("/send")
def send(body: SendRequest, db: Session = Depends(get_db), user: User = Depends(require_admin)):
    """Queue reviewed expenses for the worker."""
    mapping = wave.category_mapping(db)
    accounts = wave_accounts(db)
    queued, refused = [], []
    for item in body.items:
        def refuse(reason):
            refused.append({"expense_id": item.expense_id, "reason": reason})

        expense = wave.expenses_query(db).filter(Expense.id == item.expense_id).first()
        if expense is None:
            refuse("It has been deleted")
            continue
        record = db.query(WaveRecord).filter(WaveRecord.expense_id == expense.id).first()
        if record and record.state != WaveState.FAILED:
            refuse("It has been dealt with already")
            continue
        if wave.problems(expense, mapping, accounts):
            refuse("Something is missing")
        elif expense.payment_account.imported_by_wave:
            refuse("Wave imports this from the bank, so sending it would count it twice")
        elif not record and (not settings.wave_start_date
                             or wave.calendar_day(expense.expense_date) < settings.wave_start_date.isoformat()):
            refuse("It is older than the start date")
        elif wave.fingerprint(expense, mapping) != item.fingerprint:
            refuse("It changed since you looked. Check it and send again")
        elif record:
            # The same externalId: if Wave did take it after all, it will say so
            payload = {"request": wave.request_for(expense, mapping, record.external_id),
                       "facts": wave.facts(expense)}
            if change(db, record.id, [WaveState.FAILED],
                      {WaveRecord.state: WaveState.QUEUED, WaveRecord.payload: payload, WaveRecord.error: None}):
                queued.append(expense.id)
            else:
                refuse("It has been dealt with already")
        else:
            new_record(db, expense, mapping, WaveState.QUEUED, user)
            try:
                db.commit()
                queued.append(item.expense_id)
            except IntegrityError:  # someone else pressed Send at the same moment
                db.rollback()
                refuse("It has been dealt with already")
    return {"queued": queued, "refused": refused}


@router.post("/mark")
def mark_done(body: MarkRequest, db: Session = Depends(get_db), user: User = Depends(require_admin)):
    """It is in Wave already: matched to a bank row, typed in by hand, or found there after a lost reply."""
    expense = wave.expenses_query(db).filter(Expense.id == body.expense_id).first()
    if expense is None:
        raise HTTPException(status_code=404, detail="Expense not found")
    record = db.query(WaveRecord).filter(WaveRecord.expense_id == expense.id).first()
    if record is None:
        new_record(db, expense, wave.category_mapping(db), WaveState.DONE_IN_WAVE, user)
        try:
            db.commit()
        except IntegrityError:
            db.rollback()
            raise HTTPException(status_code=409, detail="It has been dealt with already")
    elif record.state == WaveState.UNKNOWN:
        # Keep what was sent, so that any later difference from the expense shows up
        change(db, record.id, [WaveState.UNKNOWN], {WaveRecord.state: WaveState.SENT, WaveRecord.error: None})
    elif not change(db, record.id, [WaveState.FAILED],
                    {WaveRecord.state: WaveState.DONE_IN_WAVE, WaveRecord.error: None,
                     WaveRecord.payload: {"request": record.payload["request"], "facts": wave.facts(expense)}}):
        raise HTTPException(status_code=409, detail="It has been dealt with already")
    return {"ok": True}


def record_or_404(db: Session, record_id: int) -> WaveRecord:
    record = db.get(WaveRecord, record_id)
    if record is None:
        raise HTTPException(status_code=404, detail="Not found")
    return record


@router.post("/records/{record_id}/resend")
def resend(record_id: int, db: Session = Depends(get_db)):
    """Send again something that may not have arrived. Wave refuses it if it did."""
    record_or_404(db, record_id)
    if not change(db, record_id, [WaveState.UNKNOWN],
                  {WaveRecord.state: WaveState.QUEUED, WaveRecord.error: None}):
        raise HTTPException(status_code=409, detail="It is not waiting to be sent again")
    return {"ok": True}


@router.post("/records/{record_id}/sent")
def confirm_sent(record_id: int, db: Session = Depends(get_db)):
    """An expense deleted here after a lost reply turned out to be in Wave."""
    record_or_404(db, record_id)
    if not change(db, record_id, [WaveState.UNKNOWN], {WaveRecord.state: WaveState.SENT, WaveRecord.error: None}):
        raise HTTPException(status_code=409, detail="It has been dealt with already")
    return {"ok": True}


@router.post("/records/{record_id}/acknowledge")
def acknowledge(record_id: int, db: Session = Depends(get_db)):
    """The change or deletion has been made in Wave by hand."""
    record = record_or_404(db, record_id)
    if record.state not in (WaveState.SENT, WaveState.DONE_IN_WAVE):
        raise HTTPException(status_code=409, detail="There is nothing to acknowledge")
    if record.expense_id is None:
        db.delete(record)
    else:
        expense = wave.expenses_query(db).filter(Expense.id == record.expense_id).first()
        record.payload = {"request": record.payload["request"], "facts": wave.facts(expense)}
    db.commit()
    return {"ok": True}


@router.delete("/records/{record_id}")
def undo(record_id: int, db: Session = Depends(get_db)):
    """Take back a tick, or stop a send that has not started. A deleted expense's record just goes."""
    record = record_or_404(db, record_id)
    states = [WaveState.QUEUED, WaveState.DONE_IN_WAVE]
    if record.expense_id is None:
        states += [WaveState.UNKNOWN]
    count = db.query(WaveRecord).filter(WaveRecord.id == record_id, WaveRecord.state.in_(states)).delete(
        synchronize_session=False)
    db.commit()
    if not count:
        raise HTTPException(status_code=409, detail="It can no longer be undone")
    return {"ok": True}


# --- setup ---------------------------------------------------------------------------------

def sync_row(db: Session) -> WaveSync:
    sync = db.get(WaveSync, 1)
    if sync is None:
        sync = WaveSync(id=1)
        db.add(sync)
        db.flush()
    return sync


@router.get("/setup")
def setup(db: Session = Depends(get_db)):
    sync = db.get(WaveSync, 1)
    mapping = wave.category_mapping(db)
    return {
        "start_date": settings.wave_start_date,
        "accounts": [
            {"id": a.id, "name": a.name, "type": a.type, "subtype": a.subtype}
            for a in sorted(wave_accounts(db).values(), key=lambda a: a.name.lower())
        ],
        "categories": {c.value: mapping.get(c) for c in ExpenseCategory},
        "payment_accounts": [
            PaymentAccountResponse.model_validate(a)
            for a in db.query(PaymentAccount).order_by(PaymentAccount.name)
        ],
        "sync": {
            "pending": bool(sync and sync.requested_at
                            and (not sync.finished_at or sync.finished_at < sync.requested_at)),
            "finished_at": sync.finished_at if sync else None,
            "error": sync.error if sync else None,
        },
    }


@router.post("/refresh")
def refresh(db: Session = Depends(get_db)):
    """Ask the worker to read Wave's accounts again."""
    sync_row(db).requested_at = utcnow()
    db.commit()
    return {"ok": True}


@router.put("/categories")
def set_categories(body: CategoryMapUpdate, db: Session = Depends(get_db)):
    accounts = wave_accounts(db)
    for category, account_id in body.categories.items():
        if account_id is not None and (account_id not in accounts or accounts[account_id].type != "EXPENSE"):
            raise HTTPException(status_code=400, detail="That is not one of Wave's expense categories")
        existing = db.get(WaveCategoryMap, category)
        if account_id is None:
            if existing:
                db.delete(existing)
        elif existing:
            existing.wave_account_id = account_id
        else:
            db.add(WaveCategoryMap(category=category, wave_account_id=account_id))
    db.commit()
    return {"ok": True}


def save_account(db: Session, account: PaymentAccount, body: PaymentAccountBase) -> PaymentAccount:
    if body.wave_account_id is not None and body.wave_account_id not in wave_accounts(db):
        raise HTTPException(status_code=400, detail="That is not one of Wave's accounts")
    for field, value in body.model_dump().items():
        setattr(account, field, value)
    account.name = body.name.strip()
    account.is_default = body.is_default and body.is_active
    try:
        db.flush()
    except IntegrityError:
        db.rollback()
        raise HTTPException(status_code=400, detail="There is already an account with that name")
    if account.is_default:
        db.query(PaymentAccount).filter(PaymentAccount.id != account.id).update({PaymentAccount.is_default: False})
    # What is waiting to be sent was reviewed with the old settings
    waiting: List[WaveRecord] = db.query(WaveRecord).filter(WaveRecord.state == WaveState.QUEUED).all()
    for record in waiting:
        if record.payload["facts"]["payment_account_id"] == account.id:
            db.query(WaveRecord).filter(WaveRecord.id == record.id, WaveRecord.state == WaveState.QUEUED).delete()
    db.commit()
    db.refresh(account)
    return account


@router.post("/payment-accounts", response_model=PaymentAccountResponse)
def add_payment_account(body: PaymentAccountBase, db: Session = Depends(get_db)):
    account = PaymentAccount()
    db.add(account)
    return save_account(db, account, body)


@router.put("/payment-accounts/{account_id}", response_model=PaymentAccountResponse)
def update_payment_account(account_id: int, body: PaymentAccountBase, db: Session = Depends(get_db)):
    account = db.get(PaymentAccount, account_id)
    if account is None:
        raise HTTPException(status_code=404, detail="Account not found")
    return save_account(db, account, body)
