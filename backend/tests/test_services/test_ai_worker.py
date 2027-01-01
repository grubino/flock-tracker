"""What the worker records, with the model replaced."""
import openai
import pytest
from sqlalchemy.orm import sessionmaker

from app import task_queue
from app.ai import worker
from app.ai.receipts import Reading, ReadingError
from app.models.batch_receipt import BatchItemStatus, BatchReceiptItem, BatchReceiptUpload, BatchStatus
from app.models.receipt import Receipt
from app.models.user import User
from app.models.vendor import Vendor

FIELDS = {"amount": "5.00", "line_items": []}


@pytest.fixture
def model(db, monkeypatch):
    """`model.answer` is a Reading to return or an error to raise."""
    class Model:
        answer = Reading(FIELDS, 0.001)
        seen = []

    def read_receipt(data, vendors):
        Model.seen.append((data, vendors))
        if isinstance(Model.answer, Exception):
            raise Model.answer
        return Model.answer

    monkeypatch.setattr(worker, "read_receipt", read_receipt)
    monkeypatch.setattr(worker, "SessionLocal", sessionmaker(bind=db.get_bind()))
    return Model


def add_receipt(db, data=b"picture"):
    receipt = Receipt(filename="r.jpg", file_type="image/jpeg", file_data=data)
    db.add(receipt)
    db.commit()
    return receipt


def test_a_reading_is_recorded(db, model):
    db.add_all([Vendor(name="Valley Feed"), Vendor(name="Agway")])
    receipt = add_receipt(db)

    outcome = worker.read_one(receipt.id)

    assert outcome["success"]
    assert model.seen == [(b"picture", ["Agway", "Valley Feed"])]
    db.refresh(receipt)
    assert receipt.extracted_data == outcome["result"]
    assert receipt.extracted_data["amount"] == "5.00"
    assert task_queue.READ_BY in receipt.extracted_data


@pytest.mark.parametrize("error, message", [
    (ReadingError("Too blurred"), "Too blurred"),
    (openai.OpenAIError("key sk-or-secret refused"), "The AI service could not be reached. Try again later."),
    (RuntimeError("internal detail"), "Something went wrong"),
])
def test_a_failure_says_nothing_private(db, model, error, message):
    model.answer = error
    receipt = add_receipt(db)
    assert worker.read_one(receipt.id) == {"success": False, "error": message}
    db.refresh(receipt)
    assert receipt.extracted_data is None


def test_a_batch_is_counted_and_completed(db, model):
    user = User(email="a@example.com", name="a")
    db.add(user)
    db.flush()
    batch = BatchReceiptUpload(batch_id="b", user_id=user.id, total_count=2, ocr_engine="ai")
    db.add(batch)
    db.flush()
    items = [
        BatchReceiptItem(batch_upload_id=batch.id, receipt_id=add_receipt(db, data).id, filename="r.jpg")
        for data in (b"good", b"")
    ]
    db.add_all(items)
    db.commit()

    worker.read_batch_item(items[0].id)
    db.expire_all()
    assert (batch.status, batch.processed_count) == (BatchStatus.PROCESSING, 1)

    worker.read_batch_item(items[0].id)  # delivered a second time
    worker.read_batch_item(items[1].id)
    db.expire_all()
    assert (batch.status, batch.processed_count, batch.success_count, batch.error_count) == (
        BatchStatus.COMPLETED, 2, 1, 1
    )
    assert [item.status for item in items] == [BatchItemStatus.COMPLETED, BatchItemStatus.FAILED]
    assert items[1].error_message == "The receipt has no file"


def test_redis_client_suits_the_queue_library():
    """kombu only refuses an older redis-py when it first connects, which no other test does."""
    from kombu import Connection
    from kombu.exceptions import VersionMismatch

    try:
        with Connection("redis://127.0.0.1:1/0", connect_timeout=1) as connection:
            connection.channel()
    except VersionMismatch:
        raise
    except Exception:
        pass  # nothing listens on port 1
