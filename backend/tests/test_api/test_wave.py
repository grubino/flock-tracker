"""Which expenses may go to Wave, and that none can go twice."""
from datetime import date, datetime, timedelta, timezone
from decimal import Decimal

import pytest

from app.config import settings
from app.models.expense import Expense, ExpenseCategory
from app.models.expense_line_item import ExpenseLineItem
from app.models.payment_account import PaymentAccount
from app.models.user import UserRole
from app.models.vendor import Vendor
from app.models.wave import WaveAccount, WaveCategoryMap, WaveRecord, WaveState
from app.services import wave
from app.services.auth import create_access_token, create_user, token_claims


def headers_for(db, role):
    user = create_user(db, f"{role.value}@example.com", role.value, "a long enough password", role=role)
    return {"Authorization": f"Bearer {create_access_token(token_claims(user))}"}


@pytest.fixture
def admin(db):
    return headers_for(db, UserRole.admin)


@pytest.fixture
def staff(db):
    return headers_for(db, UserRole.user)


@pytest.fixture(autouse=True)
def enabled(monkeypatch):
    monkeypatch.setattr(settings, "wave_enabled", True)
    monkeypatch.setattr(settings, "wave_start_date", date(2027, 1, 1))


@pytest.fixture
def farm(db):
    """Wave's accounts, two mapped categories, and one paying account of each kind."""
    for id, name, type in (("w-cash", "Cash on Hand", "ASSET"), ("w-feed", "Feed", "EXPENSE"),
                           ("w-vet", "Vet", "EXPENSE")):
        db.add(WaveAccount(id=id, name=name, type=type, subtype="X"))
    db.add(WaveCategoryMap(category=ExpenseCategory.FEED, wave_account_id="w-feed"))
    db.add(WaveCategoryMap(category=ExpenseCategory.VETERINARY, wave_account_id="w-vet"))
    cash = PaymentAccount(name="Cash", wave_account_id="w-cash", imported_by_wave=False)
    bank = PaymentAccount(name="Bank")
    db.add_all([cash, bank])
    db.commit()
    return {"cash": cash, "bank": bank}


def add_expense(db, account, amount="12.50", items=(), **fields):
    values = dict(category=ExpenseCategory.FEED, description="Pellets", expense_date=datetime(2027, 1, 5))
    expense = Expense(amount=Decimal(amount), payment_account=account, **{**values, **fields})
    expense.line_items = [
        ExpenseLineItem(description=d, category=c, amount=Decimal(a)) for d, c, a in items]
    db.add(expense)
    db.commit()
    return expense


def overview(client, admin):
    response = client.get("/api/wave/overview", headers=admin)
    assert response.status_code == 200, response.text
    return response.json()


def send(client, admin, *rows):
    items = [{"expense_id": r["expense_id"], "fingerprint": r["fingerprint"]} for r in rows]
    return client.post("/api/wave/send", json={"items": items}, headers=admin).json()


def record_of(db, expense_id):
    db.expire_all()
    return db.query(WaveRecord).filter(WaveRecord.expense_id == expense_id).first()


def test_a_new_paying_account_is_taken_to_be_imported_by_wave(client, db, admin, farm):
    created = client.post("/api/wave/payment-accounts", json={"name": "Card"}, headers=admin).json()
    assert created["imported_by_wave"] is True


def test_expenses_are_sorted_by_who_paid(client, db, admin, farm):
    cash = add_expense(db, farm["cash"])
    bank = add_expense(db, farm["bank"])
    nobody = add_expense(db, None)
    add_expense(db, farm["cash"], expense_date=datetime(2026, 12, 31))  # before the start date

    found = overview(client, admin)

    assert [r["expense_id"] for r in found["to_send"]] == [cash.id]
    assert [r["expense_id"] for r in found["match"]] == [bank.id]
    assert [(r["expense_id"], r["problems"]) for r in found["attention"]] == [
        (nobody.id, ["Choose which account paid for it"])]


def test_nothing_is_listed_without_a_start_date(client, db, admin, farm, monkeypatch):
    add_expense(db, farm["cash"])
    monkeypatch.setattr(settings, "wave_start_date", None)
    assert overview(client, admin)["to_send"] == []


@pytest.mark.parametrize("changes, problem", [
    (dict(category=ExpenseCategory.SEED), "Choose a Wave category for seed"),
    (dict(amount="10.00", items=[("Hay", None, "9.00")]), "The items do not add up to the total"),
])
def test_what_cannot_be_sent_says_why(client, db, admin, farm, changes, problem):
    add_expense(db, farm["cash"], **changes)
    found = overview(client, admin)
    assert found["to_send"] == []
    assert found["attention"][0]["problems"] == [problem]


def test_an_unlinked_paying_account_blocks_sending(client, db, admin, farm):
    farm["cash"].wave_account_id = None
    add_expense(db, farm["cash"])
    assert "Link the paying account" in overview(client, admin)["attention"][0]["problems"][0]


def test_what_is_sent_is_split_by_category(client, db, admin, farm):
    vendor = Vendor(name="Valley Feed Co")
    expense = add_expense(db, farm["cash"], amount="15.00", vendor=vendor, items=[
        ("Pellets", None, "10.00"), ("Drench", ExpenseCategory.VETERINARY, "4.00"), ("Hay", ExpenseCategory.FEED, "1")])

    assert send(client, admin, overview(client, admin)["to_send"][0]) == {"queued": [expense.id], "refused": []}

    record = record_of(db, expense.id)
    assert record.state == WaveState.QUEUED
    assert record.payload["request"] == {
        "externalId": record.external_id,
        "date": "2027-01-05",
        "description": "Valley Feed Co – Pellets",
        "notes": f"Flock Tracker expense #{expense.id}",
        "anchor": {"accountId": "w-cash", "amount": "15.00", "direction": "WITHDRAWAL"},
        "lineItems": [
            {"accountId": "w-feed", "amount": "11.00", "balance": "INCREASE", "description": "Pellets, Hay"},
            {"accountId": "w-vet", "amount": "4.00", "balance": "INCREASE", "description": "Drench"},
        ],
    }


def test_an_expense_is_not_queued_twice(client, db, admin, farm):
    add_expense(db, farm["cash"])
    row = overview(client, admin)["to_send"][0]
    assert len(send(client, admin, row, row)["queued"]) == 1
    assert send(client, admin, row)["queued"] == []
    assert db.query(WaveRecord).count() == 1


def test_a_bank_imported_expense_is_never_sent(client, db, admin, farm):
    add_expense(db, farm["bank"])
    answer = send(client, admin, overview(client, admin)["match"][0])
    assert answer["queued"] == []
    assert "count it twice" in answer["refused"][0]["reason"]


def test_what_changed_after_review_is_not_sent(client, db, admin, farm):
    expense = add_expense(db, farm["cash"])
    row = overview(client, admin)["to_send"][0]
    expense.amount = Decimal("13.00")
    db.commit()
    assert "changed" in send(client, admin, row)["refused"][0]["reason"]


def test_editing_a_queued_expense_takes_it_back_for_review(client, db, admin, staff, farm):
    expense = add_expense(db, farm["cash"])
    send(client, admin, overview(client, admin)["to_send"][0])
    client.put(f"/api/expenses/{expense.id}", json={"amount": "14.00"}, headers=staff)
    assert record_of(db, expense.id) is None
    assert overview(client, admin)["to_send"][0]["amount"] == "14.00"


def sent_expense(client, db, admin, farm, state=WaveState.SENT):
    expense = add_expense(db, farm["cash"])
    send(client, admin, overview(client, admin)["to_send"][0])
    record = record_of(db, expense.id)
    record.state = state
    db.commit()
    return expense, record.id


def test_a_change_after_sending_is_pointed_out_until_acknowledged(client, db, admin, staff, farm):
    expense, record_id = sent_expense(client, db, admin, farm)
    assert overview(client, admin)["done_count"] == 1

    client.put(f"/api/expenses/{expense.id}", json={"amount": "14.00"}, headers=staff)
    row = overview(client, admin)["attention"][0]
    assert (row["kind"], row["sent"]["amount"], row["amount"]) == ("changed", "12.50", "14.00")

    assert client.post(f"/api/wave/records/{record_id}/acknowledge", headers=admin).status_code == 200
    assert overview(client, admin)["attention"] == []


def test_a_deletion_after_sending_is_pointed_out(client, db, admin, staff, farm):
    expense, record_id = sent_expense(client, db, admin, farm)
    assert client.delete(f"/api/expenses/{expense.id}", headers=staff).status_code == 200

    row = overview(client, admin)["attention"][0]
    assert (row["kind"], row["amount"], row["expense_id"]) == ("deleted", "12.50", None)
    client.post(f"/api/wave/records/{record_id}/acknowledge", headers=admin)
    assert overview(client, admin)["attention"] == []


def test_sending_again_after_a_lost_reply_keeps_the_same_id(client, db, admin, farm):
    expense, record_id = sent_expense(client, db, admin, farm, WaveState.UNKNOWN)
    before = record_of(db, expense.id).external_id
    assert overview(client, admin)["attention"][0]["kind"] == "unknown"

    assert client.post(f"/api/wave/records/{record_id}/resend", headers=admin).status_code == 200
    record = record_of(db, expense.id)
    assert (record.state, record.external_id) == (WaveState.QUEUED, before)
    assert client.post(f"/api/wave/records/{record_id}/resend", headers=admin).status_code == 409


def test_a_refused_one_can_be_sent_again(client, db, admin, farm):
    expense, _ = sent_expense(client, db, admin, farm, WaveState.FAILED)
    before = record_of(db, expense.id).external_id
    row = overview(client, admin)["attention"][0]
    assert row["kind"] == "failed"
    assert send(client, admin, row)["queued"] == [expense.id]
    assert record_of(db, expense.id).external_id == before


def test_a_tick_can_be_taken_back_and_a_send_cannot(client, db, admin, farm):
    add_expense(db, farm["bank"])
    row = overview(client, admin)["match"][0]
    client.post("/api/wave/mark", json={"expense_id": row["expense_id"]}, headers=admin)
    done = overview(client, admin)["done"][0]
    assert done["state"] == "done_in_wave"
    assert client.delete(f"/api/wave/records/{done['record_id']}", headers=admin).status_code == 200
    assert len(overview(client, admin)["match"]) == 1

    _, record_id = sent_expense(client, db, admin, farm)
    assert client.delete(f"/api/wave/records/{record_id}", headers=admin).status_code == 409


def test_categories_and_accounts_must_be_waves(client, db, admin, farm):
    assert client.put("/api/wave/categories", json={"categories": {"seed": "w-cash"}}, headers=admin).status_code == 400
    assert client.put("/api/wave/categories", json={"categories": {"seed": "w-feed", "feed": None}},
                      headers=admin).status_code == 200
    assert client.get("/api/wave/setup", headers=admin).json()["categories"]["seed"] == "w-feed"
    bad = {"name": "Card", "wave_account_id": "nope"}
    assert client.post("/api/wave/payment-accounts", json=bad, headers=admin).status_code == 400
    taken = {"name": "Cash"}
    assert client.post("/api/wave/payment-accounts", json=taken, headers=admin).status_code == 400


def test_there_is_one_default_account(client, db, admin, farm):
    for account in ("cash", "bank"):
        client.put(f"/api/wave/payment-accounts/{farm[account].id}",
                   json={"name": account, "is_default": True}, headers=admin)
    listed = client.get("/api/payment-accounts", headers=admin).json()
    assert [a["name"] for a in listed if a["is_default"]] == ["bank"]


def test_an_unknown_paying_account_is_refused(client, db, staff):
    expense = {"category": "feed", "amount": "1.00", "description": "x",
               "expense_date": "2027-01-05T00:00:00Z", "payment_account_id": 99}
    assert client.post("/api/expenses", json=expense, headers=staff).status_code == 400


def test_who_may_do_what(client, db, admin, staff, farm, monkeypatch):
    assert client.get("/api/payment-accounts", headers=staff).status_code == 200
    assert client.get("/api/wave/overview", headers=staff).status_code == 403
    assert client.get("/api/wave/overview").status_code == 401
    tunnel = {"X-Forwarded-For": "203.0.113.7"}
    assert client.get("/api/wave/overview", headers={**admin, **tunnel}).status_code == 404
    assert client.get("/api/payment-accounts", headers={**staff, **tunnel}).status_code == 200
    assert client.post("/api/payment-accounts", headers={**admin, **tunnel}).status_code == 404
    monkeypatch.setattr(settings, "wave_enabled", False)
    assert client.get("/api/wave/overview", headers=admin).status_code == 404


def test_the_day_is_the_one_the_form_sent():
    evening_before = datetime(2027, 1, 4, 17, 0, tzinfo=timezone(timedelta(hours=-7)))
    assert wave.calendar_day(evening_before) == "2027-01-05"
    assert wave.calendar_day(datetime(2027, 1, 5)) == "2027-01-05"
