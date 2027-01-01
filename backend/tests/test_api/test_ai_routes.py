"""The server's half of the AI features: it queues work and reports how it went."""
import io

import pytest
from fastapi import Depends, FastAPI
from fastapi.testclient import TestClient
from PIL import Image

from app import task_queue
from app.config import settings
from app.database.database import get_db
from app.models.batch_receipt import BatchReceiptItem, BatchReceiptUpload
from app.models.receipt import Receipt
from app.models.user import UserRole
from app.routers.agent import router as agent_router
from app.services import ai_limits
from app.services.auth import create_access_token, create_user, require_user


def photo():
    buffer = io.BytesIO()
    Image.new("RGB", (40, 40), "white").save(buffer, "JPEG")
    return buffer.getvalue()


def token_for(db, role):
    user = create_user(db, f"{role.value}@example.com", role.value, "a long enough password", role=role)
    return {"Authorization": f"Bearer {create_access_token({'sub': user.email, 'role': role.value})}"}


@pytest.fixture
def staff(db):
    return token_for(db, UserRole.user)


@pytest.fixture
def queued(monkeypatch):
    """Stands in for the queue, so that nothing is sent to a real Redis."""
    sent = []

    def send(task, *args, expires=None):
        sent.append((task, *args))
        return f"task-{len(sent)}"

    monkeypatch.setattr(task_queue, "send", send)
    monkeypatch.setattr(settings, "receipt_uploads_enabled", True)
    return sent


def add_receipt(db, **fields):
    receipt = Receipt(filename="r.jpg", file_type="image/jpeg", file_data=photo(), **fields)
    db.add(receipt)
    db.commit()
    return receipt


def upload_batch(client, staff, count):
    files = [("files", (f"{n}.jpg", photo(), "image/jpeg")) for n in range(count)]
    return client.post("/api/receipts/batch-upload", files=files, headers=staff)


def test_reading_a_receipt_is_queued(client, db, staff, queued):
    receipt = add_receipt(db)
    response = client.post(f"/api/receipts/{receipt.id}/process", headers=staff)
    assert response.json() == {"status": "processing", "task_id": "task-1"}
    assert queued == [(task_queue.READ_RECEIPT, receipt.id)]


def test_a_receipt_is_not_paid_for_twice(client, db, staff, queued):
    reading = {"amount": "5.00", "line_items": [], task_queue.READ_BY: "a model"}
    receipt = add_receipt(db, extracted_data=reading)
    response = client.post(f"/api/receipts/{receipt.id}/process", headers=staff)
    assert response.json()["result"] == reading
    assert queued == []


def test_what_the_old_ocr_left_is_read_again(client, db, staff, queued):
    receipt = add_receipt(db, raw_text="T0TAL 5.OO", extracted_data={"total": "5.OO", "items": []})
    assert client.post(f"/api/receipts/{receipt.id}/process", headers=staff).json()["status"] == "processing"


def test_a_batch_is_one_task_for_each_receipt(client, db, staff, queued):
    response = upload_batch(client, staff, 3)
    assert response.status_code == 200, response.text
    items = db.query(BatchReceiptItem).order_by(BatchReceiptItem.id).all()
    assert queued == [(task_queue.READ_BATCH_ITEM, item.id) for item in items]
    assert len(items) == 3


def test_a_batch_that_cannot_be_queued_leaves_nothing_behind(client, db, staff, queued, monkeypatch):
    def down(*args, **kwargs):
        raise task_queue.QueueUnavailable("no Redis")

    monkeypatch.setattr(task_queue, "send", down)
    assert upload_batch(client, staff, 2).status_code == 503
    assert db.query(Receipt).count() == db.query(BatchReceiptItem).count() == db.query(BatchReceiptUpload).count() == 0


def test_readings_are_limited_for_each_person(client, db, staff, queued, monkeypatch):
    monkeypatch.setitem(ai_limits.LIMITS, "readings", (2, 60))
    receipt = add_receipt(db)
    # A batch over the limit is refused whole, and does not use the limit up
    assert upload_batch(client, staff, 3).status_code == 429
    codes = [client.post(f"/api/receipts/{receipt.id}/process", headers=staff).status_code for _ in range(3)]
    assert codes == [200, 200, 429]
    assert len(queued) == 2


def test_saving_and_deleting_an_expense_keeps_the_batch_up_to_date(client, db, staff, queued):
    upload_batch(client, staff, 2)
    first, second = db.query(BatchReceiptItem).order_by(BatchReceiptItem.id).all()
    expense = {
        "category": "feed", "amount": "5.00", "description": "Pellets",
        "expense_date": "2026-12-14T00:00:00", "receipt_id": first.receipt_id,
    }

    saved = client.post("/api/expenses", json=expense, headers=staff).json()
    db.expire_all()
    assert (first.expense_id, second.expense_id) == (saved["id"], None)

    client.put(f"/api/expenses/{saved['id']}", json={"receipt_id": second.receipt_id}, headers=staff)
    db.expire_all()
    assert (first.expense_id, second.expense_id) == (None, saved["id"])

    assert client.delete(f"/api/expenses/{saved['id']}", headers=staff).status_code == 200
    db.expire_all()
    assert (first.expense_id, second.expense_id) == (None, None)


# The app only has these routes when AGENT_ENABLED is set at startup, so they get one of their own
@pytest.fixture
def agent(db):
    app = FastAPI()
    app.include_router(agent_router, prefix="/api/agent", dependencies=[Depends(require_user)])
    app.dependency_overrides[get_db] = lambda: db
    return TestClient(app)


def test_a_question_is_queued_and_its_answer_passed_on(agent, staff, queued, monkeypatch):
    response = agent.post("/api/agent/query", json={"question": "How many sheep?"}, headers=staff)
    assert response.json() == {"task_id": "task-1", "status": "pending"}
    assert queued == [(task_queue.ANSWER_QUESTION, "How many sheep?")]

    done = {"status": "completed", "result": {"answer": "Four", "sql": "SELECT 4"}}
    monkeypatch.setattr(task_queue, "outcome", lambda task_id: done)
    assert agent.get("/api/agent/query/task-1", headers=staff).json() == {"task_id": "task-1", **done}


def test_questions_are_for_staff_and_limited(agent, db, staff, queued, monkeypatch):
    ask = lambda headers: agent.post("/api/agent/query", json={"question": "?"}, headers=headers).status_code
    assert ask(token_for(db, UserRole.customer)) == 403
    monkeypatch.setitem(ai_limits.LIMITS, "questions", (1, 60))
    assert [ask(staff), ask(staff)] == [200, 429]


@pytest.mark.parametrize("state, value, expected", [
    ("PENDING", None, {"status": "pending"}),
    ("STARTED", None, {"status": "pending"}),
    ("SUCCESS", {"success": True, "result": {"amount": "5.00"}}, {"status": "completed", "result": {"amount": "5.00"}}),
    ("SUCCESS", {"success": False, "error": "Too blurred"}, {"status": "failed", "error": "Too blurred"}),
    ("FAILURE", ValueError("secret detail"), {"status": "failed", "error": "The request could not be completed"}),
    ("REVOKED", None, {"status": "failed", "error": "The request could not be completed"}),
])
def test_task_outcomes(monkeypatch, state, value, expected):
    class Task:
        def __init__(self, task_id, app):
            self.state, self.result = state, value

    monkeypatch.setattr(task_queue, "AsyncResult", Task)
    monkeypatch.setattr(task_queue, "_client", lambda: None)
    assert task_queue.outcome("x") == expected
