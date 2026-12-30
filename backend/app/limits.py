"""Limit request bodies before they are read.

FastAPI reads the whole body, spooling uploads to disk, before it checks who is calling. So
the size limit has to be applied here, and large uploads need a valid token up front.
"""
import jwt
from fastapi import HTTPException
from starlette.responses import JSONResponse

from app.config import settings

MB = 1024 * 1024
DEFAULT_LIMIT = 1 * MB

# Path prefix -> limit. Each is the file limit the route enforces, plus room for the form.
UPLOAD_LIMITS = (
    ("/api/photographs/upload/", 11 * MB),
    ("/api/necropsy-reports/upload/", 51 * MB),
    ("/api/receipts/batch-upload", 101 * MB),
    ("/api/receipts/upload", 21 * MB),
    ("/api/animals/import-csv", 5 * MB),
    ("/api/events/import-csv", 5 * MB),
)


def _has_valid_token(headers: dict) -> bool:
    scheme, _, token = headers.get(b"authorization", b"").decode("latin-1").partition(" ")
    if scheme.lower() != "bearer" or not token:
        return False
    try:
        jwt.decode(token, settings.secret_key, algorithms=[settings.algorithm])
    except jwt.PyJWTError:
        return False
    return True


class BodyLimitMiddleware:
    def __init__(self, app):
        self.app = app

    async def __call__(self, scope, receive, send):
        if scope["type"] != "http" or scope["method"] in ("GET", "HEAD", "OPTIONS"):
            await self.app(scope, receive, send)
            return

        headers = dict(scope["headers"])
        limit = DEFAULT_LIMIT
        for prefix, upload_limit in UPLOAD_LIMITS:
            if scope["path"].startswith(prefix):
                if not _has_valid_token(headers):
                    await self._reject(401, "Could not validate credentials", scope, receive, send)
                    return
                limit = upload_limit
                break

        declared = headers.get(b"content-length", b"")
        if declared.isdigit() and int(declared) > limit:
            await self._reject(413, "Request is too large", scope, receive, send)
            return

        received = 0

        async def limited_receive():
            # A chunked request declares no length, so count what actually arrives.
            nonlocal received
            message = await receive()
            if message["type"] == "http.request":
                received += len(message.get("body", b""))
                if received > limit:
                    raise HTTPException(status_code=413, detail="Request is too large")
            return message

        await self.app(scope, limited_receive, send)

    @staticmethod
    async def _reject(status_code, detail, scope, receive, send):
        await JSONResponse({"detail": detail}, status_code=status_code)(scope, receive, send)
