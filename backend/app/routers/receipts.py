from fastapi import APIRouter, Depends, HTTPException, UploadFile, File, status
from fastapi.responses import Response
from sqlalchemy.orm import Session
from typing import List
import os
import shutil
from pathlib import Path
import logging
import uuid
import tempfile

from celery import Celery
from celery.result import AsyncResult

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
    OCRResult,
    BatchReceiptUploadResponse,
    BatchReceiptStatusResponse,
)
from app.schemas.expense import ExpenseResponse
from app.routers.auth import get_current_active_user
from app.services.uploads import InvalidUpload, check_image, check_pdf
from app.config import settings

logger = logging.getLogger(__name__)

REDIS_URL = settings.redis_url
CELERY_AVAILABLE = bool(REDIS_URL)

if CELERY_AVAILABLE:
    # Create Celery client to send tasks (not execute them)
    celery_app = Celery("flock_tracker_api", broker=REDIS_URL, backend=REDIS_URL)
    # Configure serialization to match worker
    celery_app.conf.update(
        task_serializer="json",
        accept_content=["json"],
        result_serializer="json",
        timezone="UTC",
        enable_utc=True,
        result_extended=True,  # Include more metadata in results
    )
    logger.info(f"Celery client initialized with broker: {REDIS_URL[:20]}...")
else:
    celery_app = None
    logger.warning(
        "REDIS_URL not set - Celery unavailable, will use synchronous processing"
    )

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
    ocr_engine: str = "tesseract",
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_active_user),
):
    """
    Upload multiple receipts for batch processing

    Args:
        files: List of receipt files to upload
        ocr_engine: OCR engine to use for all receipts ("tesseract", "easyocr", or "got-ocr")

    Returns:
        Batch upload metadata with batch_id for tracking progress
    """

    require_receipt_uploads()
    from app.services.ocr_service_router import OCRServiceRouter  # loads the OCR libraries

    # Validate OCR engine
    if not OCRServiceRouter.validate_engine(ocr_engine):
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail=f"Invalid OCR engine. Choose {', '.join(OCRServiceRouter.SUPPORTED_ENGINES)}",
        )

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

    # Generate unique batch ID
    batch_id = str(uuid.uuid4())

    try:
        # Create batch record
        batch = BatchReceiptUpload(
            batch_id=batch_id,
            user_id=current_user.id,
            total_count=len(files),
            ocr_engine=ocr_engine,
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
            f"Batch upload created: batch_id={batch_id}, total_count={len(files)}, ocr_engine={ocr_engine}"
        )

        # Queue Celery task for background processing
        if CELERY_AVAILABLE:
            task = celery_app.send_task(
                "workers.tasks.process_batch_receipts", args=[batch_id]
            )
            logger.info(
                f"Queued batch processing task: task_id={task.id}, batch_id={batch_id}"
            )
        else:
            logger.warning(
                f"Celery not available - batch {batch_id} will not be processed automatically"
            )
            # TODO: Consider implementing synchronous fallback or returning error

        return batch

    except Exception as e:
        db.rollback()
        logger.error(f"Error creating batch upload: {str(e)}")
        raise HTTPException(
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
            detail="Error creating batch upload",
        )


@router.get("/celery-status")
async def celery_status(current_user: User = Depends(get_current_active_user)):
    """Check if Celery is available and connected"""
    if not CELERY_AVAILABLE:
        return {"available": False, "message": "REDIS_URL not configured"}

    try:
        # Try to inspect workers
        i = celery_app.control.inspect()
        stats = i.stats()

        if stats:
            return {
                "available": True,
                "workers_online": len(stats),
                "workers": list(stats.keys()),
            }
        else:
            return {
                "available": True,
                "workers_online": 0,
                "message": "No workers are currently running",
            }
    except Exception:
        logger.exception("Cannot reach the Celery broker")
        return {
            "available": True,
            "error": "Cannot reach the task queue",
            "message": "Celery client initialized but cannot connect to broker/workers",
        }


@router.post("/{receipt_id}/process")
async def process_receipt(
    receipt_id: int,
    ocr_engine: str = "tesseract",  # Options: "tesseract", "easyocr", or "got-ocr"
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_active_user),
):
    """
    Process a receipt with OCR and extract structured data (async with Celery)

    Args:
        receipt_id: ID of the receipt to process
        ocr_engine: OCR engine to use - "tesseract" (default), "easyocr", or "got-ocr"
    """

    receipt = db.query(Receipt).filter(Receipt.id == receipt_id).first()
    if not receipt:
        raise HTTPException(status_code=404, detail="Receipt not found")

    # Check if already processed
    if receipt.raw_text:
        result = {"raw_text": receipt.raw_text}
        if receipt.extracted_data:
            result.update(receipt.extracted_data)
        return {"status": "completed", "task_id": None, "result": result}

    require_receipt_uploads()
    from app.services.ocr_service_router import OCRServiceRouter  # loads the OCR libraries

    # Validate OCR engine
    if not OCRServiceRouter.validate_engine(ocr_engine):
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail=f"Invalid OCR engine. Choose {', '.join(OCRServiceRouter.SUPPORTED_ENGINES)}",
        )

    try:
        if CELERY_AVAILABLE:
            # Queue OCR processing task by name (worker will handle it)
            # TODO: Update worker to support ocr_engine parameter
            task = celery_app.send_task(
                "workers.tasks.process_receipt_ocr", args=[receipt_id, ocr_engine]
            )
            return {
                "status": "processing",
                "task_id": task.id,
                "message": f"OCR processing started with {ocr_engine}",
                "ocr_engine": ocr_engine,
            }
        else:
            # Fallback to synchronous processing
            # Get file data from database and write to temp file
            if not receipt.file_data:
                raise HTTPException(
                    status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
                    detail="Receipt has no file data",
                )

            # Create temp file
            # From the stored type, not the uploaded name, which the sender chose
            file_ext = {"application/pdf": "pdf", "image/png": "png"}.get(receipt.file_type, "jpg")
            temp_file = tempfile.NamedTemporaryFile(delete=False, suffix=f".{file_ext}")
            temp_file.write(receipt.file_data)
            temp_file.close()
            temp_path = temp_file.name

            try:
                vendors = db.query(Vendor).all()
                known_vendor_names = [v.name for v in vendors]

                # Process with OCR service router
                raw_text, extracted_data = OCRServiceRouter.process_receipt(
                    ocr_engine=ocr_engine,
                    file_path=temp_path,
                    file_type=receipt.file_type,
                    known_vendor_names=known_vendor_names
                )

                receipt.raw_text = raw_text
                receipt.extracted_data = extracted_data
                db.commit()
            finally:
                # Clean up temp file
                try:
                    os.unlink(temp_path)
                except:
                    pass

            result = {"raw_text": raw_text}
            result.update(extracted_data)
            return {
                "status": "completed",
                "task_id": None,
                "result": result,
                "ocr_engine": ocr_engine,
            }

    except HTTPException:
        raise
    except Exception:
        logger.exception(f"Error processing receipt {receipt_id}")
        raise HTTPException(
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
            detail="Error processing receipt",
        )


@router.get("/task/{task_id}")
async def get_task_status(
    task_id: str, current_user: User = Depends(get_current_active_user)
):
    """Check the status of an OCR processing task"""

    if not CELERY_AVAILABLE:
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            detail="Celery not available",
        )

    try:
        task = AsyncResult(task_id, app=celery_app)

        if task.state == "PENDING":
            return {
                "status": "pending",
                "task_id": task_id,
                "message": "Task is waiting to be processed",
            }
        elif task.state == "PROCESSING":
            return {
                "status": "processing",
                "task_id": task_id,
                "message": (
                    task.info.get("status", "Processing...")
                    if task.info
                    else "Processing..."
                ),
            }
        elif task.state == "SUCCESS":
            return {"status": "completed", "task_id": task_id, "result": task.result}
        elif task.state == "FAILURE":
            logger.warning(f"Task {task_id} failed: {task.info}")
            return {"status": "failed", "task_id": task_id, "error": "Processing failed"}
        else:
            return {"status": task.state.lower(), "task_id": task_id}
    except Exception:
        # Catch serialization errors and other issues
        logger.exception(f"Error retrieving status of task {task_id}")
        raise HTTPException(
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
            detail="Error retrieving task status",
        )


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


@router.post("/{receipt_id}/extract-expense")
async def extract_expense_data(
    receipt_id: int,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_active_user),
):
    """
    Extract structured expense data from receipt OCR text using local LLM

    Args:
        receipt_id: ID of the receipt to extract from
    """
    require_receipt_uploads()
    from app.services.llm_expense_extractor import LLMExpenseExtractor

    receipt = db.query(Receipt).filter(Receipt.id == receipt_id).first()
    if not receipt:
        raise HTTPException(status_code=404, detail="Receipt not found")

    # Check if receipt has been processed with OCR
    if not receipt.raw_text:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Receipt has not been processed with OCR yet. Process it first using /receipts/{receipt_id}/process",
        )

    # Get LLM URL from environment variable
    llm_url = os.getenv("LLM_URL", "http://localhost:8080/v1")

    # Use retry wrapper for robust extraction
    result = await LLMExpenseExtractor.extract_expense_data_with_retry(
        ocr_text=receipt.raw_text, llm_url=llm_url, timeout=120, max_retries=3
    )

    if result["success"]:
        logger.info(
            f"LLM extracted expense data for receipt {receipt_id} in {result['attempts']} attempt(s)"
        )
        return {
            "status": "success",
            "receipt_id": receipt_id,
            "expense_data": result["data"],
            "attempts": result["attempts"],
        }
    else:
        logger.error(
            f"LLM extraction failed for receipt {receipt_id} after {result['attempts']} attempts: {result['error']}"
        )
        return {
            "status": "failed",
            "receipt_id": receipt_id,
            "error": result["error"],
            "attempts": result["attempts"],
        }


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
