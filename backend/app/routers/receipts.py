from fastapi import APIRouter, Depends, HTTPException, UploadFile, File, status
from fastapi.responses import Response
from sqlalchemy.orm import Session
from typing import List
import os
from pathlib import Path
import logging
import uuid

from app.database.database import get_db
from app.models.receipt import Receipt
from app.models.vendor import Vendor
from app.models.user import User
from app.models.expense import Expense
from app.models.batch_receipt import (
    BatchReceiptUpload,
    BatchReceiptItem,
    BatchStatus,
    BatchItemStatus,
)
from app.schemas.receipt import (
    ReceiptResponse,
    BatchReceiptUploadResponse,
    BatchReceiptStatusResponse,
)
from app.schemas.expense import ExpenseResponse
from app.routers.auth import get_current_active_user
from app.services.uploads import InvalidUpload, check_image, check_pdf
from app.config import settings
from app.services import ai_limits
from app import task_queue

logger = logging.getLogger(__name__)

router = APIRouter(prefix="/receipts", tags=["receipts"])


def require_receipt_uploads() -> None:
    if not settings.receipt_uploads_enabled:
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            detail="Receipt uploading is turned off",
        )

# Configure upload directory
# Use /data/uploads for Render Disk or uploads/receipts for local dev
UPLOAD_DIR = Path(os.getenv("UPLOAD_DIR", "uploads/receipts"))
UPLOAD_DIR.mkdir(parents=True, exist_ok=True)

# Allowed file types
ALLOWED_EXTENSIONS = {".jpg", ".jpeg", ".png", ".pdf"}
ALLOWED_MIME_TYPES = {"image/jpeg", "image/png", "application/pdf"}


def check_receipt_contents(file: UploadFile) -> None:
    """The name and MIME type are the sender's claim; check the bytes."""
    try:
        if file.content_type == "application/pdf":
            check_pdf(file.file)
        else:
            check_image(file.file, formats=("JPEG", "MPO", "PNG"))
    except InvalidUpload as error:
        raise HTTPException(status_code=400, detail=f"{file.filename}: {error}")


@router.post("/upload", response_model=ReceiptResponse)
async def upload_receipt(
    file: UploadFile = File(...),
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_active_user),
):
    """Upload a receipt image or PDF for OCR processing"""

    require_receipt_uploads()

    # Validate file type
    file_ext = os.path.splitext(file.filename)[1].lower()
    if file_ext not in ALLOWED_EXTENSIONS:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail=f"File type not allowed. Allowed types: {', '.join(ALLOWED_EXTENSIONS)}",
        )

    if file.content_type not in ALLOWED_MIME_TYPES:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail=f"MIME type not allowed. Allowed types: {', '.join(ALLOWED_MIME_TYPES)}",
        )

    check_receipt_contents(file)

    # Read file data into memory
    try:
        file_data = await file.read()
        file_size = len(file_data)
        logger.info(f"File uploaded: {file.filename} (size: {file_size} bytes)")
    except Exception as e:
        logger.error(f"Error reading file {file.filename}: {str(e)}")
        raise HTTPException(
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
            detail="Error reading file",
        )

    # Create receipt record with file data in database
    receipt = Receipt(
        filename=file.filename,
        file_path=None,  # No longer using filesystem
        file_type=file.content_type,
        file_data=file_data,
    )
    db.add(receipt)
    db.commit()
    db.refresh(receipt)

    logger.info(
        f"Receipt saved to database: ID={receipt.id}, filename={receipt.filename}"
    )

    return receipt


@router.post("/batch-upload", response_model=BatchReceiptUploadResponse)
async def batch_upload_receipts(
    files: List[UploadFile] = File(...),
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_active_user),
):
    """
    Upload multiple receipts for batch processing

    Each one is read by the AI worker, then waits for someone to check it and save the expense.

    Args:
        files: List of receipt files to upload

    Returns:
        Batch upload metadata with batch_id for tracking progress
    """

    require_receipt_uploads()

    # Validate at least one file
    if not files:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="No files provided",
        )

    # Validate all files before processing
    for file in files:
        file_ext = os.path.splitext(file.filename)[1].lower()
        if file_ext not in ALLOWED_EXTENSIONS:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail=f"File type not allowed for '{file.filename}'. Allowed types: {', '.join(ALLOWED_EXTENSIONS)}",
            )

        if file.content_type not in ALLOWED_MIME_TYPES:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail=f"MIME type not allowed for '{file.filename}'. Allowed types: {', '.join(ALLOWED_MIME_TYPES)}",
            )

    for file in files:
        check_receipt_contents(file)

    ai_limits.spend("readings", current_user.id, len(files))

    # Generate unique batch ID
    batch_id = str(uuid.uuid4())

    try:
        # Create batch record
        batch = BatchReceiptUpload(
            batch_id=batch_id,
            user_id=current_user.id,
            total_count=len(files),
            ocr_engine="ai",  # the column is from the days of a choice
            status=BatchStatus.PENDING,
        )
        db.add(batch)
        db.flush()  # Get batch.id

        # Process each file and create receipt + batch item records
        for file in files:
            # Read file data
            try:
                file_data = await file.read()
                file_size = len(file_data)
                logger.info(
                    f"Batch file uploaded: {file.filename} (size: {file_size} bytes)"
                )
            except Exception as e:
                logger.error(f"Error reading batch file {file.filename}: {str(e)}")
                raise HTTPException(
                    status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
                    detail=f"Error reading file '{file.filename}'",
                )

            # Create receipt record
            receipt = Receipt(
                filename=file.filename,
                file_path=None,
                file_type=file.content_type,
                file_data=file_data,
            )
            db.add(receipt)
            db.flush()  # Get receipt.id

            # Create batch item record
            batch_item = BatchReceiptItem(
                batch_upload_id=batch.id,
                receipt_id=receipt.id,
                filename=file.filename,
                status=BatchItemStatus.PENDING,
            )
            db.add(batch_item)

        db.commit()
        db.refresh(batch)

        logger.info(
            f"Batch upload created: batch_id={batch_id}, total_count={len(files)}"
        )

    except Exception as e:
        db.rollback()
        logger.error(f"Error creating batch upload: {str(e)}")
        raise HTTPException(
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
            detail="Error creating batch upload",
        )

    try:
        for item in batch.items:
            task_queue.send(task_queue.READ_BATCH_ITEM, item.id)
    except task_queue.QueueUnavailable:
        # Nothing will read these. Take them out again, so that a retry does not double them.
        receipts = [item.receipt for item in batch.items]
        db.delete(batch)
        db.flush()
        for receipt in receipts:
            db.delete(receipt)
        db.commit()
        raise

    return batch


@router.post("/{receipt_id}/process")
def process_receipt(
    receipt_id: int,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_active_user),
):
    """Have the AI worker read a receipt. Poll /receipts/task/{task_id} for the fields."""
    receipt = db.query(Receipt).filter(Receipt.id == receipt_id).first()
    if not receipt:
        raise HTTPException(status_code=404, detail="Receipt not found")

    reading = receipt.extracted_data or {}
    if task_queue.READ_BY in reading:
        return {"status": "completed", "task_id": None, "result": reading}

    require_receipt_uploads()
    if not receipt.file_data:
        raise HTTPException(status_code=400, detail="Receipt has no file")
    ai_limits.spend("readings", current_user.id)
    task_id = task_queue.send(task_queue.READ_RECEIPT, receipt.id, expires=600)
    return {"status": "processing", "task_id": task_id}


@router.get("/task/{task_id}")
def get_task_status(
    task_id: str, current_user: User = Depends(get_current_active_user)
):
    """How a reading is going: pending, completed with a result, or failed with an error."""
    return {"task_id": task_id, **task_queue.outcome(task_id)}


@router.get("/", response_model=List[ReceiptResponse])
def get_receipts(
    skip: int = 0,
    limit: int = 100,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_active_user),
):
    """Get all receipts"""
    receipts = db.query(Receipt).offset(skip).limit(limit).all()
    return receipts


@router.get("/{receipt_id}", response_model=ReceiptResponse)
def get_receipt(
    receipt_id: int,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_active_user),
):
    """Get a specific receipt"""
    receipt = db.query(Receipt).filter(Receipt.id == receipt_id).first()
    if not receipt:
        raise HTTPException(status_code=404, detail="Receipt not found")
    return receipt


@router.get("/{receipt_id}/image")
def get_receipt_image(
    receipt_id: int,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_active_user),
):
    """Get the receipt image file"""
    receipt = db.query(Receipt).filter(Receipt.id == receipt_id).first()
    if not receipt:
        raise HTTPException(status_code=404, detail="Receipt not found")

    if not receipt.file_data:
        raise HTTPException(status_code=404, detail="Receipt image not found")

    # Return the image with appropriate content type
    return Response(content=receipt.file_data, media_type=receipt.file_type)


@router.delete("/{receipt_id}")
def delete_receipt(
    receipt_id: int,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_active_user),
):
    """Delete a receipt and its file"""
    receipt = db.query(Receipt).filter(Receipt.id == receipt_id).first()
    if not receipt:
        raise HTTPException(status_code=404, detail="Receipt not found")

    # Delete file
    try:
        if os.path.exists(receipt.file_path):
            os.remove(receipt.file_path)
    except Exception as e:
        # Log error but continue with database deletion
        logger.warning(f"Error deleting file for receipt {receipt_id}: {str(e)}")

    db.delete(receipt)
    db.commit()
    logger.info(f"Receipt deleted: ID={receipt_id}")
    return {"message": "Receipt deleted successfully"}


@router.get("/batch/{batch_id}", response_model=BatchReceiptStatusResponse)
def get_batch_status(
    batch_id: str,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_active_user),
):
    """
    Get the status of a batch receipt upload

    Args:
        batch_id: UUID of the batch to check

    Returns:
        Batch metadata with list of all items and their statuses
    """
    batch = (
        db.query(BatchReceiptUpload)
        .filter(BatchReceiptUpload.batch_id == batch_id)
        .first()
    )
    if not batch:
        raise HTTPException(status_code=404, detail="Batch not found")

    # Check authorization - only the user who created the batch can view it
    if batch.user_id != current_user.id:
        raise HTTPException(status_code=403, detail="Not authorized to view this batch")

    return batch


@router.get("/batch/{batch_id}/expenses")
def get_batch_expenses(
    batch_id: str,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_active_user),
):
    """
    Get all expenses created by a batch upload

    Args:
        batch_id: UUID of the batch

    Returns:
        List of expense records created by this batch
    """
    batch = (
        db.query(BatchReceiptUpload)
        .filter(BatchReceiptUpload.batch_id == batch_id)
        .first()
    )
    if not batch:
        raise HTTPException(status_code=404, detail="Batch not found")

    # Check authorization
    if batch.user_id != current_user.id:
        raise HTTPException(status_code=403, detail="Not authorized to view this batch")

    # Get all expenses from this batch's items
    expenses = (
        db.query(Expense)
        .join(BatchReceiptItem, BatchReceiptItem.expense_id == Expense.id)
        .filter(BatchReceiptItem.batch_upload_id == batch.id)
        .all()
    )

    return expenses
