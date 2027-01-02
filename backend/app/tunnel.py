"""Rules for requests that arrive through the public ngrok tunnel.

The tunnel is for the staff Android app and nothing else, so it can reach only the routes
listed here. Everything else answers 404, as if it did not exist. Login and roles are still
checked by the routes themselves; this is a second wall in front of them.
"""
from starlette.responses import JSONResponse

from app.config import settings

# Method and exact path
_ALLOWED_EXACT = {
    ("GET", "/api"),
    ("GET", "/api/auth/me"),
    ("GET", "/api/payment-accounts"),
    ("POST", "/api/auth/login"),
    ("POST", "/api/auth/refresh"),
}

# Any method, on this path and below
_ALLOWED_PREFIXES = (
    "/api/agent/query",
    "/api/animals",
    "/api/breeds",
    "/api/care-schedules",
    "/api/events",
    "/api/expenses",
    "/api/locations",
    "/api/necropsy-reports",
    "/api/orders",
    "/api/photographs",
    "/api/products",
    "/api/receipts",
    "/api/vendors",
)

_FORWARDING_HEADERS = (b"x-forwarded-for", b"x-forwarded-host")


def on_tunnel_port(scope) -> bool:
    """Whether the request arrived on the tunnel's listener. A client cannot choose this."""
    server = scope.get("server")
    return bool(settings.tunnel_port and server and server[1] == settings.tunnel_port)


def is_tunnel(scope) -> bool:
    """Whether the request came through the tunnel.

    The listening port is the reliable signal, because a client cannot choose it. The
    forwarding headers ngrok adds are a second one, in case it is pointed at the LAN port.
    """
    if on_tunnel_port(scope):
        return True
    return any(name in _FORWARDING_HEADERS for name, _ in scope.get("headers", []))


def client_ip(request) -> str:
    """The caller's address. Through the tunnel it is the last one ngrok appended."""
    if is_tunnel(request.scope):
        forwarded = request.headers.get("x-forwarded-for", "").split(",")[-1].strip()
        if forwarded:
            return forwarded
    return request.client.host if request.client else "unknown"


def allowed_through_tunnel(method: str, path: str) -> bool:
    segments = path.split("/")[1:]
    if any(segment in ("", ".", "..") for segment in segments[:-1]) or segments[-1] in (".", ".."):
        return False
    if (method, path) in _ALLOWED_EXACT:
        return True
    return any(path == prefix or path.startswith(prefix + "/") for prefix in _ALLOWED_PREFIXES)


class TunnelGuardMiddleware:
    """Plain ASGI middleware, so that it covers websockets as well as HTTP."""

    def __init__(self, app):
        self.app = app

    async def __call__(self, scope, receive, send):
        if scope["type"] == "websocket" and is_tunnel(scope):
            # Live video is LAN only: it would use up the tunnel's data allowance in minutes.
            await send({"type": "websocket.close", "code": 1008})
            return
        if (
            scope["type"] == "http"
            and is_tunnel(scope)
            and not allowed_through_tunnel(scope["method"], scope["path"])
        ):
            await JSONResponse({"detail": "Not Found"}, status_code=404)(scope, receive, send)
            return
        await self.app(scope, receive, send)
