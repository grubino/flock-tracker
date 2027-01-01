"""Caps on what one person can ask of the model, which costs money for every request."""
from fastapi import HTTPException

from app.services.login_limiter import login_limiter

# how many, per how many seconds
LIMITS = {
    "questions": (30, 60 * 60),
    "readings": (100, 24 * 60 * 60),
}


def spend(kind: str, user_id: int, amount: int = 1):
    limit, window = LIMITS[kind]
    if not login_limiter.spend(f"ai:{kind}:{user_id}", amount, limit, window):
        raise HTTPException(status_code=429, detail=f"You have reached the limit on {kind}. Try again later.")
