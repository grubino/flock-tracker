"""The queue between the web server and the AI worker.

The server has no internet access, so it only puts work on the queue. The worker
(app/ai/worker.py) takes it off and leaves the outcome in Redis. Both are JSON, never pickles.
"""
import logging
from typing import Optional

from celery import Celery
from celery.result import AsyncResult

from app.config import settings

logger = logging.getLogger(__name__)

QUEUE = "ai"
READ_RECEIPT = "ai.read_receipt"
READ_BATCH_ITEM = "ai.read_batch_item"
ANSWER_QUESTION = "ai.answer_question"

# A key the worker adds to receipts.extracted_data. Readings left by the old OCR lack it.
READ_BY = "read_by"


class QueueUnavailable(Exception):
    pass


def new_celery(name: str) -> Celery:
    """Settings the two ends have to agree on."""
    celery = Celery(name, broker=settings.redis_url, backend=settings.redis_url)
    celery.conf.update(
        task_default_queue=QUEUE,
        task_serializer="json",
        result_serializer="json",
        accept_content=["json"],
        result_expires=3600,
        broker_connection_retry_on_startup=True,
    )
    return celery


_sender: Optional[Celery] = None


def _client() -> Celery:
    global _sender
    if not settings.redis_url:
        raise QueueUnavailable("REDIS_URL is not set")
    if _sender is None:
        _sender = new_celery("flock_tracker_api")
        # A request must not hang on a Redis that does not answer
        timeouts = {"socket_timeout": 5, "socket_connect_timeout": 5}
        _sender.conf.update(
            broker_transport_options=timeouts,
            redis_socket_timeout=5,
            redis_socket_connect_timeout=5,
        )
    return _sender


def send(task: str, *args, expires: Optional[int] = None) -> str:
    """Queue a task and return its id. `expires`: seconds after which it is not worth starting."""
    try:
        return _client().send_task(task, args=list(args), expires=expires, retry=False).id
    except QueueUnavailable:
        raise
    except Exception as error:
        logger.exception("Cannot queue %s", task)
        raise QueueUnavailable(str(error))


def outcome(task_id: str) -> dict:
    """{"status": "pending"}, {"status": "completed", "result": ...} or {"status": "failed", "error": ...}.

    An id nobody knows also reads as pending, so a caller has to give up after a while.
    """
    try:
        task = AsyncResult(task_id, app=_client())
        state, value = task.state, task.result
    except QueueUnavailable:
        raise
    except Exception as error:
        logger.exception("Cannot look up task %s", task_id)
        raise QueueUnavailable(str(error))
    if state == "SUCCESS" and isinstance(value, dict):
        if value.get("success"):
            return {"status": "completed", "result": value.get("result")}
        return {"status": "failed", "error": value.get("error")}
    if state in ("SUCCESS", "FAILURE", "REVOKED"):
        return {"status": "failed", "error": "The request could not be completed"}
    return {"status": "pending"}
