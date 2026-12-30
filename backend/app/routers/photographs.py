import os
import uuid
import shutil
import logging
from typing import List, Optional
from pathlib import Path

from fastapi import APIRouter, Depends, HTTPException, UploadFile, File, Form, status
from fastapi.responses import FileResponse
from sqlalchemy.orm import Session

from app.database.database import get_db
from app.models.photograph import Photograph
from app.models.animal import Animal
from app.schemas.photograph import (
    Photograph as PhotographSchema,
    PhotographCreate,
    PhotographUpdate,
    PhotographUploadResponse
)
from app.services.uploads import IMAGE_FORMATS, InvalidUpload, check_image, make_thumbnail

logger = logging.getLogger(__name__)

router = APIRouter(prefix="/api/photographs", tags=["photographs"])

# Configuration
UPLOAD_DIR = Path("uploads/photos")
UPLOAD_DIR.mkdir(parents=True, exist_ok=True)
THUMBNAIL_DIR = Path("uploads/thumbs")
# A photo never changes once stored, so let the phone keep it rather than fetch it again.
CACHE_HEADERS = {"Cache-Control": "private, max-age=86400"}
MAX_FILE_SIZE = 10 * 1024 * 1024  # 10MB
ALLOWED_EXTENSIONS = {".jpg", ".jpeg", ".png", ".gif", ".webp"}
ALLOWED_MIME_TYPES = {"image/jpeg", "image/png", "image/gif", "image/webp"}


def thumbnail_path(photograph: Photograph) -> Path:
    return THUMBNAIL_DIR / f"{Path(photograph.filename).stem}.jpg"


def validate_image_file(file: UploadFile) -> None:
    """Validate uploaded image file"""
    if not file.filename:
        raise HTTPException(status_code=400, detail="No filename provided")

    # Check file extension
    file_ext = Path(file.filename).suffix.lower()
    if file_ext not in ALLOWED_EXTENSIONS:
        raise HTTPException(
            status_code=400,
            detail=f"File type {file_ext} not allowed. Allowed types: {', '.join(ALLOWED_EXTENSIONS)}"
        )

    # Check MIME type
    if file.content_type not in ALLOWED_MIME_TYPES:
        raise HTTPException(
            status_code=400,
            detail=f"MIME type {file.content_type} not allowed"
        )


@router.post("/upload/{animal_id}", response_model=PhotographUploadResponse)
async def upload_photograph(
    animal_id: int,
    file: UploadFile = File(...),
    caption: Optional[str] = Form(None),
    description: Optional[str] = Form(None),
    is_primary: bool = Form(False),
    db: Session = Depends(get_db)
):
    """Upload a photograph for an animal"""

    # Validate animal exists
    animal = db.query(Animal).filter(Animal.id == animal_id).first()
    if not animal:
        raise HTTPException(status_code=404, detail="Animal not found")

    # Validate file
    validate_image_file(file)

    # Check file size
    file.file.seek(0, 2)  # Move to end of file
    file_size = file.file.tell()
    file.file.seek(0)  # Reset to beginning

    if file_size > MAX_FILE_SIZE:
        raise HTTPException(
            status_code=400,
            detail=f"File too large. Maximum size: {MAX_FILE_SIZE // 1024 // 1024}MB"
        )

    # The name says it is an image; check that the contents do too
    try:
        format_name, width, height = check_image(file.file)
    except InvalidUpload as error:
        raise HTTPException(status_code=400, detail=str(error))
    mime_type, file_ext = IMAGE_FORMATS[format_name]

    # Generate unique filename
    unique_filename = f"{uuid.uuid4()}{file_ext}"
    file_path = UPLOAD_DIR / unique_filename

    try:
        # Save file
        with open(file_path, "wb") as buffer:
            shutil.copyfileobj(file.file, buffer)

        # If this is set as primary, unset any existing primary photos
        if is_primary:
            db.query(Photograph).filter(
                Photograph.animal_id == animal_id,
                Photograph.is_primary == True
            ).update({Photograph.is_primary: False})

        # Create database record
        photograph = Photograph(
            animal_id=animal_id,
            filename=unique_filename,
            original_filename=file.filename,
            file_path=str(file_path),
            file_size=file_size,
            mime_type=mime_type,
            width=width,
            height=height,
            caption=caption,
            description=description,
            is_primary=is_primary
        )

        db.add(photograph)
        db.commit()
        db.refresh(photograph)

        return PhotographUploadResponse(
            photograph=PhotographSchema.model_validate(photograph),
            message="Photograph uploaded successfully"
        )

    except Exception:
        # Clean up file if database operation failed
        logger.exception("Failed to upload photograph")
        if file_path.exists():
            file_path.unlink()
        raise HTTPException(status_code=500, detail="Failed to upload photograph")


@router.get("/animal/{animal_id}", response_model=List[PhotographSchema])
def get_animal_photographs(animal_id: int, db: Session = Depends(get_db)):
    """Get all photographs for an animal"""
    animal = db.query(Animal).filter(Animal.id == animal_id).first()
    if not animal:
        raise HTTPException(status_code=404, detail="Animal not found")

    photographs = db.query(Photograph).filter(
        Photograph.animal_id == animal_id
    ).order_by(Photograph.is_primary.desc(), Photograph.created_at.desc()).all()

    return photographs


@router.get("/{photograph_id}", response_model=PhotographSchema)
def get_photograph(photograph_id: int, db: Session = Depends(get_db)):
    """Get a specific photograph"""
    photograph = db.query(Photograph).filter(Photograph.id == photograph_id).first()
    if not photograph:
        raise HTTPException(status_code=404, detail="Photograph not found")

    return photograph


@router.get("/{photograph_id}/file")
def get_photograph_file(photograph_id: int, db: Session = Depends(get_db)):
    """Serve the actual image file"""
    photograph = db.query(Photograph).filter(Photograph.id == photograph_id).first()
    if not photograph:
        raise HTTPException(status_code=404, detail="Photograph not found")

    file_path = Path(photograph.file_path)
    if not file_path.exists():
        raise HTTPException(status_code=404, detail="Image file not found")

    return FileResponse(
        path=file_path,
        media_type=photograph.mime_type,
        filename=photograph.original_filename,
        headers=CACHE_HEADERS,
    )


@router.get("/{photograph_id}/thumbnail")
def get_photograph_thumbnail(photograph_id: int, db: Session = Depends(get_db)):
    """Serve a small copy for lists, made the first time it is asked for"""
    photograph = db.query(Photograph).filter(Photograph.id == photograph_id).first()
    if not photograph:
        raise HTTPException(status_code=404, detail="Photograph not found")

    file_path = Path(photograph.file_path)
    if not file_path.exists():
        raise HTTPException(status_code=404, detail="Image file not found")

    small = thumbnail_path(photograph)
    if not small.exists():
        try:
            make_thumbnail(file_path, small)
        except Exception:
            logger.exception(f"Could not make a thumbnail of photograph {photograph_id}")
            return FileResponse(path=file_path, media_type=photograph.mime_type, headers=CACHE_HEADERS)

    return FileResponse(path=small, media_type="image/jpeg", headers=CACHE_HEADERS)


@router.put("/{photograph_id}", response_model=PhotographSchema)
def update_photograph(
    photograph_id: int,
    photograph_update: PhotographUpdate,
    db: Session = Depends(get_db)
):
    """Update photograph metadata"""
    photograph = db.query(Photograph).filter(Photograph.id == photograph_id).first()
    if not photograph:
        raise HTTPException(status_code=404, detail="Photograph not found")

    # If setting as primary, unset other primary photos for the same animal
    if photograph_update.is_primary is True:
        db.query(Photograph).filter(
            Photograph.animal_id == photograph.animal_id,
            Photograph.id != photograph_id,
            Photograph.is_primary == True
        ).update({Photograph.is_primary: False})

    # Update fields
    update_data = photograph_update.model_dump(exclude_unset=True)
    for field, value in update_data.items():
        setattr(photograph, field, value)

    db.commit()
    db.refresh(photograph)

    return photograph


@router.delete("/{photograph_id}")
def delete_photograph(photograph_id: int, db: Session = Depends(get_db)):
    """Delete a photograph"""
    photograph = db.query(Photograph).filter(Photograph.id == photograph_id).first()
    if not photograph:
        raise HTTPException(status_code=404, detail="Photograph not found")

    # Delete file from filesystem
    thumbnail_path(photograph).unlink(missing_ok=True)
    file_path = Path(photograph.file_path)
    if file_path.exists():
        try:
            file_path.unlink()
        except Exception as e:
            # Log the error but don't fail the request
            print(f"Warning: Could not delete file {file_path}: {e}")

    # Delete from database
    db.delete(photograph)
    db.commit()

    return {"message": "Photograph deleted successfully"}


@router.post("/{photograph_id}/set-primary")
def set_primary_photograph(photograph_id: int, db: Session = Depends(get_db)):
    """Set a photograph as the primary photo for an animal"""
    photograph = db.query(Photograph).filter(Photograph.id == photograph_id).first()
    if not photograph:
        raise HTTPException(status_code=404, detail="Photograph not found")

    # Unset all primary photos for this animal
    db.query(Photograph).filter(
        Photograph.animal_id == photograph.animal_id,
        Photograph.is_primary == True
    ).update({Photograph.is_primary: False})

    # Set this photo as primary
    photograph.is_primary = True
    db.commit()

    return {"message": "Primary photograph updated successfully"}