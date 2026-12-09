from fastapi import APIRouter, Depends, HTTPException
from sqlalchemy.orm import Session
from sqlalchemy import func
from typing import List
from pydantic import BaseModel
from datetime import datetime
from app.database.database import get_db
from app.models.breed import Breed
from app.services.auth import get_current_active_user, require_user
from app.models.user import User

router = APIRouter(prefix="/breeds", tags=["breeds"])


class BreedOut(BaseModel):
    id: int
    name: str
    created_at: datetime

    class Config:
        from_attributes = True


class BreedCreate(BaseModel):
    name: str


@router.get("", response_model=List[BreedOut])
def get_breeds(
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_active_user)
):
    """List all known breeds, ordered alphabetically."""
    return db.query(Breed).order_by(Breed.name).all()


@router.post("", response_model=BreedOut)
def create_breed(
    body: BreedCreate,
    db: Session = Depends(get_db),
    current_user: User = Depends(require_user)
):
    """Create a new breed, or return the existing one if it already exists (case-insensitive)."""
    normalized = _normalize(body.name)
    if not normalized:
        raise HTTPException(status_code=400, detail="Breed name must not be empty")
    existing = db.query(Breed).filter(func.lower(Breed.name) == normalized.lower()).first()
    if existing:
        return existing
    breed = Breed(name=normalized)
    db.add(breed)
    db.commit()
    db.refresh(breed)
    return breed


def _normalize(name: str) -> str:
    """Strip whitespace and apply title case."""
    return name.strip().title()


def upsert_breed(name: str, db: Session) -> str:
    """Ensure a breed name exists in the lookup table; return the canonical name."""
    normalized = _normalize(name)
    if not normalized:
        return name
    existing = db.query(Breed).filter(func.lower(Breed.name) == normalized.lower()).first()
    if existing:
        return existing.name
    breed = Breed(name=normalized)
    db.add(breed)
    db.flush()
    return normalized
