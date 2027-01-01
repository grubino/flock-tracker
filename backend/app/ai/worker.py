"""The AI worker: the one part of the app that talks to the internet.

flock-tracker-ai.service runs it under its own account:

    celery -A app.ai.worker worker

It records readings as the database role flock_ai, which can do little else
(systemd/ai-db-roles.sql). It never creates expenses or vendors.
"""
import logging
from typing import Callable

from celery.exceptions import SoftTimeLimitExceeded
from openai import OpenAIError

import app.models  # noqa: F401  (the models refer to each other by name)
from app import task_queue
from app.ai import client
from app.ai.questions import QuestionError, answer_question
from app.ai.receipts import ReadingError, read_receipt
from app.database.database import SessionLocal
from app.models.batch_receipt import BatchItemStatus, BatchReceiptItem, BatchReceiptUpload, BatchStatus
from app.models.receipt import Receipt
from app.models.vendor import Vendor
from app.services.uploads import InvalidUpload

logger = logging.getLogger(__name__)

celery_app = task_queue.new_celery("flock_tracker_ai")
celery_app.conf.update(
    worker_concurrency=2,
    worker_prefetch_multiplier=1,  # a batch must not sit in front of a question
    task_soft_time_limit=150,
    task_time_limit=180,
    worker_enable_remote_control=False,  # nothing needs to command the worker through Redis
)


def _attempt(what: str, work: Callable[[], dict]) -> dict:
    """What the server is told: the result, or a message fit to show."""
    try:
        return {"success": True, "result": work()}
    except (InvalidUpload, ReadingError, QuestionError) as error:
        return {"success": False, "error": str(error)}
    except OpenAIError:
        logger.exception("%s: the model could not be reached", what)
        return {"success": False, "error": "The AI service could not be reached. Try again later."}
    except SoftTimeLimitExceeded:
        logger.warning("%s took too long", what)
        return {"success": False, "error": "That took too long"}
    except Exception:
        logger.exception("%s failed", what)
        return {"success": False, "error": "Something went wrong"}


def _read(receipt_id: int) -> dict:
    # No transaction is held open while the model is working
    with SessionLocal() as db:
        receipt = db.get(Receipt, receipt_id)
        if receipt is None or not receipt.file_data:
            raise ReadingError("The receipt has no file")
        data = bytes(receipt.file_data)
        vendors = [name for (name,) in db.query(Vendor.name).order_by(Vendor.name)]
    reading = read_receipt(data, vendors)
    logger.info("Read receipt %s (cost: %s)", receipt_id, reading.cost)
    fields = {**reading.fields, task_queue.READ_BY: client.model_name()}
    with SessionLocal() as db:
        receipt = db.get(Receipt, receipt_id)
        if receipt is None:
            raise ReadingError("The receipt was deleted")
        receipt.extracted_data = fields
        db.commit()
    return fields


@celery_app.task(name=task_queue.READ_RECEIPT)
def read_one(receipt_id: int) -> dict:
    return _attempt(f"Receipt {receipt_id}", lambda: _read(receipt_id))


@celery_app.task(name=task_queue.READ_BATCH_ITEM)
def read_batch_item(item_id: int) -> None:
    with SessionLocal() as db:
        item = db.get(BatchReceiptItem, item_id)
        if item is None or item.status in (BatchItemStatus.COMPLETED, BatchItemStatus.FAILED):
            return  # delivered twice: it is counted already
        receipt_id, batch_id = item.receipt_id, item.batch_upload_id
        item.status = BatchItemStatus.PROCESSING
        item.llm_attempts += 1
        db.query(BatchReceiptUpload).filter(
            BatchReceiptUpload.id == batch_id, BatchReceiptUpload.status == BatchStatus.PENDING
        ).update({BatchReceiptUpload.status: BatchStatus.PROCESSING})
        db.commit()

    outcome = _attempt(f"Batch item {item_id}", lambda: _read(receipt_id))

    with SessionLocal() as db:
        item = db.get(BatchReceiptItem, item_id)
        if item is None:
            return
        item.status = BatchItemStatus.COMPLETED if outcome["success"] else BatchItemStatus.FAILED
        item.error_message = outcome.get("error")
        # Counted in the database, because two of these can finish at once
        counter = BatchReceiptUpload.success_count if outcome["success"] else BatchReceiptUpload.error_count
        batch = db.query(BatchReceiptUpload).filter(BatchReceiptUpload.id == batch_id)
        batch.update({
            BatchReceiptUpload.processed_count: BatchReceiptUpload.processed_count + 1,
            counter: counter + 1,
        })
        batch.filter(BatchReceiptUpload.processed_count >= BatchReceiptUpload.total_count).update(
            {BatchReceiptUpload.status: BatchStatus.COMPLETED}
        )
        db.commit()


@celery_app.task(name=task_queue.ANSWER_QUESTION)
def answer(question: str) -> dict:
    return _attempt("Question", lambda: answer_question(question))
