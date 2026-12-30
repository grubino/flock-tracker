"""Check that uploaded files are what they claim to be, and make photo thumbnails."""
import os
import uuid
from pathlib import Path

from PIL import Image, ImageOps

# Comfortably above phone cameras, far below what would exhaust memory when decoded.
MAX_IMAGE_PIXELS = 70_000_000

# Pillow's name for the format -> (media type, file extension). MPO is what some phones
# write for an ordinary photo.
IMAGE_FORMATS = {
    "JPEG": ("image/jpeg", ".jpg"),
    "MPO": ("image/jpeg", ".jpg"),
    "PNG": ("image/png", ".png"),
    "GIF": ("image/gif", ".gif"),
    "WEBP": ("image/webp", ".webp"),
}

THUMBNAIL_SIZE = (480, 480)


class InvalidUpload(ValueError):
    pass


def check_image(file, formats=tuple(IMAGE_FORMATS)):
    """Return (format, width, height) for a real image in one of `formats`."""
    try:
        file.seek(0)
        with Image.open(file) as image:
            format_name, (width, height) = image.format, image.size
            if format_name not in formats:
                raise InvalidUpload("That kind of image is not allowed")
            if width * height > MAX_IMAGE_PIXELS:
                raise InvalidUpload("That image is too large")
            image.verify()
    except InvalidUpload:
        raise
    except Exception:
        raise InvalidUpload("That file is not a readable image")
    finally:
        file.seek(0)
    return format_name, width, height


def check_pdf(file):
    file.seek(0)
    head = file.read(1024)
    file.seek(0)
    if b"%PDF-" not in head:
        raise InvalidUpload("That file is not a PDF")


def make_thumbnail(source: Path, destination: Path):
    destination.parent.mkdir(parents=True, exist_ok=True)
    with Image.open(source) as image:
        if image.width * image.height > MAX_IMAGE_PIXELS:
            raise InvalidUpload("That image is too large")
        image.draft("RGB", THUMBNAIL_SIZE)  # decode JPEGs at reduced size
        upright = ImageOps.exif_transpose(image)
        upright.thumbnail(THUMBNAIL_SIZE)
        # Write beside it and rename, so a second request never reads half a file.
        partial = destination.with_name(f"{uuid.uuid4()}.partial")
        upright.convert("RGB").save(partial, "JPEG", quality=75)
    os.replace(partial, destination)
