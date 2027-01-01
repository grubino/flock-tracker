from datetime import datetime

from app.models.expense import Expense, ExpenseCategory
from app.models.user import UserRole
from app.models.vendor import Vendor
from app.services.auth import create_access_token, create_user, token_claims


def test_expenses_can_be_filtered_by_part_of_a_vendor_name(client, db):
    user = create_user(db, "staff@example.com", "staff", "a long enough password", role=UserRole.user)
    headers = {"Authorization": f"Bearer {create_access_token(token_claims(user))}"}
    for description, vendor in (("Pellets", Vendor(name="Valley Feed Co")), ("Posts", Vendor(name="Hardware")),
                                ("Cash", None)):
        db.add(Expense(category=ExpenseCategory.FEED, amount=1, description=description,
                       expense_date=datetime(2026, 12, 14), vendor=vendor))
    db.commit()

    response = client.get("/api/expenses", params={"vendor": "feed"}, headers=headers)

    assert response.status_code == 200
    assert [e["description"] for e in response.json()] == ["Pellets"]
