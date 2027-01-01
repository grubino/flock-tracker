"""Questions about the farm in plain words. The AI worker answers them (app/ai/questions.py)."""
from fastapi import APIRouter, Depends
from pydantic import BaseModel, Field

from app import task_queue
from app.models.user import User
from app.services import ai_limits
from app.services.auth import get_current_active_user

router = APIRouter()


class AgentQueryRequest(BaseModel):
    question: str = Field(..., min_length=1, max_length=1000, description="A question about the farm's records")


@router.post("/query", tags=["Agent"])
def ask(request: AgentQueryRequest, current_user: User = Depends(get_current_active_user)):
    """Queue a question. Poll /query/{task_id} for the answer."""
    ai_limits.spend("questions", current_user.id)
    task_id = task_queue.send(task_queue.ANSWER_QUESTION, request.question, expires=600)
    return {"task_id": task_id, "status": "pending"}


@router.get("/query/{task_id}", tags=["Agent"])
def get_answer(task_id: str, current_user: User = Depends(get_current_active_user)):
    """pending, completed with {"answer", "sql"} as the result, or failed with an error."""
    return {"task_id": task_id, **task_queue.outcome(task_id)}
