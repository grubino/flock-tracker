"""What belongs in Wave, and in what shape.

An expense paid from an account Wave does not import can be sent. One paid from an account Wave
imports from the bank is only listed, to be matched by hand: sending it would count it twice.
"""
import hashlib
import json
from datetime import datetime, timezone
from decimal import Decimal

from sqlalchemy.orm import Session, selectinload

from app.models.expense import Expense
from app.models.wave import WaveCategoryMap, WaveRecord, WaveState

CENT = Decimal("0.01")
MAX_TEXT = 200
# States in which Wave has the expense, or may have
IN_WAVE = (WaveState.SENDING, WaveState.SENT, WaveState.UNKNOWN, WaveState.DONE_IN_WAVE)


def calendar_day(moment: datetime) -> str:
    """The day the expense is dated.

    The forms send midnight UTC, and a column that keeps time zones hands that back in the database's
    zone, where it can be the evening before. A column that does not keep them hands back no zone.
    """
    if moment.tzinfo is not None:
        moment = moment.astimezone(timezone.utc)
    return moment.date().isoformat()


def money(amount) -> str:
    return str(Decimal(amount).quantize(CENT))


def category_totals(expense: Expense) -> dict:
    """{category: (total, [item descriptions])}. An item without a category takes the expense's."""
    if not expense.line_items:
        return {expense.category: (Decimal(expense.amount), [])}
    totals = {}
    for item in sorted(expense.line_items, key=lambda i: i.id):
        category = item.category or expense.category
        total, names = totals.get(category, (Decimal(0), []))
        totals[category] = (total + Decimal(item.amount), names + [item.description])
    return totals


def facts(expense: Expense) -> dict:
    """What matters about an expense once it is in Wave: a change to these has to be made there too."""
    return {
        "date": calendar_day(expense.expense_date),
        "amount": money(expense.amount),
        "payment_account_id": expense.payment_account_id,
        "description": expense.description,
        "lines": sorted([category.value, money(total)] for category, (total, _) in category_totals(expense).items()),
    }


def request_for(expense: Expense, mapping: dict, external_id: str = None) -> dict:
    """The input of Wave's moneyTransactionCreate, less the business, which the worker knows."""
    account = expense.payment_account
    vendor = f"{expense.vendor.name} – " if expense.vendor else ""
    request = {
        "date": calendar_day(expense.expense_date),
        "description": f"{vendor}{expense.description}"[:MAX_TEXT],
        "notes": f"Flock Tracker expense #{expense.id}",
        "anchor": {
            "accountId": account.wave_account_id if account else None,
            "amount": money(expense.amount),
            "direction": "WITHDRAWAL",
        },
        "lineItems": [],
    }
    for category, (total, names) in category_totals(expense).items():
        line = {"accountId": mapping.get(category), "amount": money(total), "balance": "INCREASE"}
        if names:
            line["description"] = ", ".join(names)[:MAX_TEXT]
        request["lineItems"].append(line)
    if external_id:
        request["externalId"] = external_id
    return request


def problems(expense: Expense, mapping: dict, accounts: dict) -> list:
    """Why an expense cannot be sent. `accounts`: Wave's accounts that are not archived, by id."""
    found = []
    account = expense.payment_account
    if account is None:
        return ["Choose which account paid for it"]
    if account.imported_by_wave:
        return []  # it is matched by hand, so nothing else is needed
    if account.wave_account_id not in accounts:
        found.append(f"Link the paying account “{account.name}” to a Wave account")
    totals = category_totals(expense)
    for category in totals:
        if mapping.get(category) not in accounts:
            found.append(f"Choose a Wave category for {category.value}")
    if sum(total for total, _ in totals.values()) != Decimal(expense.amount):
        found.append("The items do not add up to the total")
    if any(total <= 0 for total, _ in totals.values()):
        found.append("An item is not more than zero")
    return found


def fingerprint(expense: Expense, mapping: dict) -> str:
    """Changes when what would be sent changes, so that nothing unreviewed goes out."""
    seen = {"request": request_for(expense, mapping), "facts": facts(expense)}
    return hashlib.sha256(json.dumps(seen, sort_keys=True).encode()).hexdigest()


def category_mapping(db: Session) -> dict:
    return {row.category: row.wave_account_id for row in db.query(WaveCategoryMap)}


def expenses_query(db: Session):
    return db.query(Expense).options(
        selectinload(Expense.line_items), selectinload(Expense.vendor), selectinload(Expense.payment_account))


def expense_changed(db: Session, expense_id: int) -> None:
    """Drop a send that has not happened yet, so that the new version is reviewed first."""
    db.query(WaveRecord).filter(
        WaveRecord.expense_id == expense_id,
        WaveRecord.state.in_((WaveState.QUEUED, WaveState.FAILED)),
    ).delete(synchronize_session=False)


def expense_deleted(db: Session, expense_id: int) -> None:
    """Keep the record of what is in Wave, and forget the rest."""
    expense_changed(db, expense_id)
    db.query(WaveRecord).filter(WaveRecord.expense_id == expense_id).update(
        {WaveRecord.expense_id: None}, synchronize_session=False)
