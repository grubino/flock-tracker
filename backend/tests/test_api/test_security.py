"""Who can reach what. These are the rules that make it safe to open the tunnel."""
import io
import re
import subprocess
import sys
import time
from datetime import timedelta
from pathlib import Path

import jwt
import pytest
from fastapi.routing import APIRoute, APIWebSocketRoute, iter_route_contexts
from PIL import Image
from pydantic import ValidationError
from starlette.websockets import WebSocketDisconnect

from app.config import Settings, settings
from app.main import app
from app.models.animal import Animal, AnimalType
from app.models.event import Event, EventType
from app.models.receipt import Receipt
from app.models.user import UserRole
from app.routers import livestreams, necropsy_reports, photographs
from app.services.auth import create_access_token, create_user, password_stamp, token_claims
from app.tunnel import allowed_through_tunnel, is_tunnel

PASSWORD = "correct-horse-battery"
# What ngrok adds to everything it forwards
TUNNEL = {"X-Forwarded-For": "203.0.113.7"}

# The only routes that answer without a login. Think hard before adding to this.
PUBLIC_ROUTES = {
    ("GET", "/api"),
    ("GET", "/health"),
    ("GET", "/"),
    ("GET", "/{full_path:path}"),
    ("GET", "/download/apk"),
    ("POST", "/api/auth/register"),
    ("POST", "/api/auth/login"),
    ("POST", "/api/auth/token"),
}


def make_user(db, role, email=None):
    return create_user(db, email or f"{role.value}@example.com", role.value, PASSWORD, role=role)


def bearer(user, **claims):
    token = create_access_token({**token_claims(user), **claims})
    return {"Authorization": f"Bearer {token}"}


@pytest.fixture
def staff(db):
    return bearer(make_user(db, UserRole.user))


@pytest.fixture
def admin(db):
    return bearer(make_user(db, UserRole.admin))


@pytest.fixture
def customer(db):
    return bearer(make_user(db, UserRole.customer))


@pytest.fixture
def sheep(db):
    animal = Animal(tag_number="S1", animal_type=AnimalType.SHEEP)
    db.add(animal)
    db.commit()
    return animal


@pytest.fixture
def receipt_uploads(monkeypatch):
    monkeypatch.setattr(settings, "receipt_uploads_enabled", True)


@pytest.fixture
def upload_dirs(tmp_path, monkeypatch):
    monkeypatch.setattr(photographs, "UPLOAD_DIR", tmp_path)
    monkeypatch.setattr(photographs, "THUMBNAIL_DIR", tmp_path / "thumbs")
    monkeypatch.setattr(necropsy_reports, "UPLOAD_DIR", tmp_path)
    return tmp_path


def jpeg(size=(1600, 1200)):
    buffer = io.BytesIO()
    Image.new("RGB", size, "green").save(buffer, "JPEG")
    return buffer.getvalue()


# --- every route ---------------------------------------------------------------------------

def routes_of(kind):
    """Every route of a kind, including those inside included routers (app.routes has no list)."""
    return (route for route in iter_route_contexts(app.routes) if isinstance(route.original_route, kind))

def test_every_route_needs_a_login_unless_listed_as_public(client):
    """A route added without a login check fails here."""
    open_routes, checked = [], set()
    for route in routes_of(APIRoute):
        path = re.sub(r"\{[^}]+\}", "1", route.path)
        for method in route.methods:
            checked.add((method, route.path_format))  # the spelling OpenAPI uses
            if (method, route.path) in PUBLIC_ROUTES:
                continue
            status = client.request(method, path).status_code
            if status != 401:
                open_routes.append((method, route.path, status))
    assert open_routes == []
    # Guard against the walk above silently finding only some routes, which would pass too
    documented = {(method.upper(), path) for path, operations in app.openapi()["paths"].items() for method in operations}
    assert len(documented) > 80
    assert documented - checked - PUBLIC_ROUTES == set()


def test_every_websocket_needs_a_token(client):
    sockets = list(routes_of(APIWebSocketRoute))
    assert sockets
    for route in sockets:
        with client.websocket_connect(re.sub(r"\{[^}]+\}", "1", route.path)) as websocket:
            websocket.send_json({"token": "nonsense"})
            with pytest.raises(WebSocketDisconnect) as closed:
                websocket.receive_text()
        assert closed.value.code == 1008
        assert closed.value.reason == "Not authorized"


def test_api_description_is_not_served(client):
    for path in ("/docs", "/redoc", "/openapi.json"):
        assert client.get(path).status_code == 404


def test_database_agent_is_off(client, staff):
    # 405: only the web pages' catch-all, which answers GET, is at that address
    assert client.post("/api/agent/query", json={"question": "hi"}, headers=staff).status_code in (404, 405)
    assert client.get("/api/agent/query/some-task", headers=staff).status_code == 404


# --- tokens and accounts -------------------------------------------------------------------

@pytest.mark.parametrize("claims, key", [
    ({"exp": int(time.time()) + 600}, "your-secret-key-here"),  # the old default
    ({"exp": int(time.time()) - 60}, None),  # expired
    ({}, None),  # never expires
])
def test_bad_tokens_are_refused(client, db, claims, key):
    admin_user = make_user(db, UserRole.admin)
    claims = {"sub": admin_user.email, "pwd": password_stamp(admin_user), **claims}
    token = jwt.encode(claims, key or settings.secret_key, "HS256")
    response = client.get("/api/admin/users", headers={"Authorization": f"Bearer {token}"})
    assert response.status_code == 401


def test_deactivated_account_loses_access_at_once(client, db):
    user = make_user(db, UserRole.customer)
    headers = bearer(user)
    assert client.get("/api/orders", headers=headers).status_code == 200
    user.is_active = False
    db.commit()
    assert client.get("/api/orders", headers=headers).status_code == 401
    login = client.post("/api/auth/login", json={"email": user.email, "password": PASSWORD})
    assert login.status_code == 401


def test_new_passwords_need_twelve_characters(client, db, admin):
    short = {"email": "new@example.com", "name": "New", "password": "elevenchars"}
    assert client.post("/api/auth/register", json=short).status_code == 422
    other = make_user(db, UserRole.user)
    response = client.post(
        f"/api/admin/users/{other.id}/reset-password",
        json={"new_password": "elevenchars"}, headers=admin,
    )
    assert response.status_code == 422


@pytest.mark.parametrize("key", ["", "short", "your-secret-key-here", "your-secret-key-change-this-in-production"])
def test_server_refuses_a_weak_secret_key(monkeypatch, key):
    monkeypatch.setenv("SECRET_KEY", key)
    monkeypatch.setenv("DATABASE_URL", "postgresql://someone:hunter2@localhost/db")
    with pytest.raises(ValidationError) as error:
        Settings(_env_file=None)
    assert "hunter2" not in str(error.value)


# --- roles ---------------------------------------------------------------------------------

@pytest.mark.parametrize("path", ["/api/animals", "/api/breeds", "/api/products", "/api/orders"])
def test_customers_can_look(client, customer, path):
    assert client.get(path, headers=customer).status_code == 200


@pytest.mark.parametrize("path", [
    "/api/locations", "/api/events", "/api/events/search?q=a", "/api/expenses", "/api/vendors",
    "/api/receipts/", "/api/care-schedules", "/api/livestreams", "/api/necropsy-reports/event/1",
])
def test_customers_cannot_see_farm_records(client, customer, staff, path):
    assert client.get(path, headers=customer).status_code == 403
    assert client.get(path, headers=staff).status_code in (200, 404)


@pytest.mark.parametrize("method, path", [
    ("POST", "/api/animals"), ("PUT", "/api/animals/1"), ("POST", "/api/breeds"),
    ("DELETE", "/api/photographs/1"), ("POST", "/api/photographs/1/set-primary"),
    ("POST", "/api/locations"), ("DELETE", "/api/locations/1"),
])
def test_customers_cannot_change_anything(client, customer, method, path):
    assert client.request(method, path, headers=customer, json={}).status_code == 403


# --- guessing passwords --------------------------------------------------------------------

def test_guessing_is_stopped(client, db):
    user = make_user(db, UserRole.user)
    wrong = {"email": user.email, "password": "wrong"}
    for _ in range(5):
        assert client.post("/api/auth/login", json=wrong).status_code == 401
    right = {"email": user.email, "password": PASSWORD}
    assert client.post("/api/auth/login", json=right).status_code == 429
    assert client.post("/api/auth/token", json=right).status_code == 429
    other = make_user(db, UserRole.admin)
    response = client.post("/api/auth/login", json={"email": other.email, "password": PASSWORD})
    assert response.status_code == 200


def test_successful_logins_are_not_counted(client, db):
    user = make_user(db, UserRole.user)
    for _ in range(8):
        response = client.post("/api/auth/login", json={"email": user.email, "password": PASSWORD})
        assert response.status_code == 200


def test_guessing_from_many_addresses_locks_the_tunnel_but_not_the_farm(client, db):
    user = make_user(db, UserRole.user)
    for attempt in range(30):
        client.post(
            "/api/auth/login", json={"email": user.email, "password": "wrong"},
            headers={"X-Forwarded-For": f"198.51.100.{attempt}"},
        )
    right = {"email": user.email, "password": PASSWORD}
    assert client.post("/api/auth/login", json=right, headers=TUNNEL).status_code == 429
    assert client.post("/api/auth/login", json=right).status_code == 200


def test_the_address_ngrok_reports_is_used_not_one_the_caller_claims(client, db):
    user = make_user(db, UserRole.user)
    wrong = {"email": user.email, "password": "wrong"}
    for attempt in range(5):
        headers = {"X-Forwarded-For": f"10.0.0.{attempt}, 203.0.113.7"}
        assert client.post("/api/auth/login", json=wrong, headers=headers).status_code == 401
    assert client.post("/api/auth/login", json=wrong, headers=TUNNEL).status_code == 429


# --- the tunnel ----------------------------------------------------------------------------

@pytest.mark.parametrize("method, path", [
    ("GET", "/"), ("GET", "/login"), ("GET", "/health"), ("GET", "/download/apk"),
    ("GET", "/assets/index.js"), ("GET", "/api/admin/users"), ("GET", "/api/%61dmin/users"),
    ("POST", "/api/auth/register"), ("POST", "/api/auth/token"), ("GET", "/api/livestreams"),
    ("GET", "/api/agent/query-stream"), ("GET", "/api/animalsX"),
])
def test_tunnel_hides_everything_the_app_does_not_need(client, admin, method, path):
    assert client.request(method, path, headers={**admin, **TUNNEL}).status_code == 404


@pytest.mark.parametrize("path", [
    "/api/animals/../admin/users", "//api/admin/users", "/api//animals", "/api/animals/./1",
    "/api/animals/..",
])
def test_tunnel_refuses_path_tricks(path):
    assert not allowed_through_tunnel("GET", path)


@pytest.mark.parametrize("method, path", [("POST", "/api/agent/query"), ("GET", "/api/agent/query/some-task")])
def test_tunnel_lets_questions_through(method, path):
    assert allowed_through_tunnel(method, path)


def test_tunnel_works_for_staff_and_not_for_customers(client, staff, customer):
    assert client.get("/api/animals", headers={**staff, **TUNNEL}).status_code == 200
    assert client.get("/api/animals", headers={**customer, **TUNNEL}).status_code == 403
    for email, expected in (("user@example.com", 200), ("customer@example.com", 401)):
        response = client.post(
            "/api/auth/login", json={"email": email, "password": PASSWORD}, headers=TUNNEL
        )
        assert response.status_code == expected


def test_tunnel_refuses_websockets(client):
    with pytest.raises(WebSocketDisconnect):
        with client.websocket_connect("/api/livestreams/1/stream", headers=TUNNEL):
            pass


def test_tunnel_is_known_by_its_port_even_without_headers(monkeypatch):
    monkeypatch.setattr(settings, "tunnel_port", 8443)
    assert is_tunnel({"server": ("127.0.0.1", 8443), "headers": []})
    assert not is_tunnel({"server": ("192.168.1.144", 443), "headers": []})


def test_app_can_read_a_refusal(client):
    """Without CORS headers the app would take a refusal for a lost connection and retry."""
    response = client.get("/api/admin/users", headers={**TUNNEL, "Origin": "https://localhost"})
    assert response.status_code == 404
    assert response.headers["access-control-allow-origin"] == "https://localhost"


# --- uploads -------------------------------------------------------------------------------

def test_photo_upload_and_thumbnail(client, staff, customer, sheep, upload_dirs):
    url = f"/api/photographs/upload/{sheep.id}"
    response = client.post(url, files={"file": ("a.jpg", jpeg(), "image/jpeg")}, headers=staff)
    assert response.status_code == 200
    photo_id = response.json()["photograph"]["id"]

    thumbnail = client.get(f"/api/photographs/{photo_id}/thumbnail", headers=customer)
    assert thumbnail.status_code == 200
    assert thumbnail.headers["cache-control"].startswith("private")
    assert max(Image.open(io.BytesIO(thumbnail.content)).size) == 480

    assert client.delete(f"/api/photographs/{photo_id}", headers=staff).status_code == 200
    assert not list(upload_dirs.rglob("*.jpg"))


def test_a_file_that_only_claims_to_be_an_image_is_refused(client, staff, sheep, upload_dirs):
    response = client.post(
        f"/api/photographs/upload/{sheep.id}",
        files={"file": ("a.jpg", b"<?php echo 1; ?>", "image/jpeg")}, headers=staff,
    )
    assert response.status_code == 400
    assert not list(upload_dirs.glob("*.*"))


def test_reports_and_receipts_are_checked_too(client, db, staff, sheep, upload_dirs, receipt_uploads):
    event = Event(animal_id=sheep.id, event_type=EventType.DEATH, event_date=None)
    event.event_date = __import__("datetime").datetime(2026, 1, 1)
    db.add(event)
    db.commit()
    fake = {"file": ("a.pdf", b"not a pdf", "application/pdf")}
    assert client.post(f"/api/necropsy-reports/upload/{event.id}", files=fake, headers=staff).status_code == 400
    assert client.post("/api/receipts/upload", files=fake, headers=staff).status_code == 400


def test_large_bodies_are_refused(client, staff, sheep, upload_dirs):
    url = f"/api/photographs/upload/{sheep.id}"
    big = {"file": ("a.jpg", b"0" * (12 * 1024 * 1024), "image/jpeg")}
    assert client.post(url, files=big, headers=staff).status_code == 413
    assert client.post("/api/auth/login", content=b"0" * (2 * 1024 * 1024)).status_code == 413


def test_uploads_need_a_token_before_the_body_is_read(client):
    big = {"file": ("a.jpg", b"0" * 1024, "image/jpeg")}
    assert client.post("/api/photographs/upload/1", files=big).status_code == 401


def test_receipt_uploading_is_off(client, db, staff):
    stored = Receipt(filename="old.jpg", file_type="image/jpeg", file_data=jpeg((40, 40)))
    db.add(stored)
    db.commit()
    files = {"file": ("r.jpg", jpeg((40, 40)), "image/jpeg")}
    for path, kwargs in (
        ("/api/receipts/upload", {"files": files}),
        ("/api/receipts/batch-upload", {"files": {"files": files["file"]}}),
        (f"/api/receipts/{stored.id}/process", {}),
    ):
        assert client.post(path, headers=staff, **kwargs).status_code == 503, path
    # what is already stored can still be seen
    assert client.get(f"/api/receipts/{stored.id}/image", headers=staff).status_code == 200


def test_server_starts_without_the_model_libraries():
    """Only the AI worker calls a model, so the server's startup must not depend on these."""
    code = (
        "import sys\n"
        "for name in ('openai', 'pypdfium2'):\n"
        "    sys.modules[name] = None  # makes importing it fail\n"
        "import app.main\n"
    )
    backend = Path(__file__).parents[2]
    result = subprocess.run([sys.executable, "-c", code], cwd=backend, capture_output=True, text=True)
    assert result.returncode == 0, result.stderr[-2000:]


# --- cameras -------------------------------------------------------------------------------

def camera(url, **extra):
    return {"name": "Barn", "stream_url": url, "stream_type": "rtsp", **extra}


@pytest.mark.parametrize("url", [
    "file:///etc/passwd", "http://192.168.1.50/", "concat:/etc/passwd", "/etc/passwd",
    "rtsp://127.0.0.1:6379/", "rtsp://localhost/", "rtsp://0.0.0.0/",
])
def test_only_cameras_can_be_added(client, staff, url):
    assert client.post("/api/livestreams", json=camera(url), headers=staff).status_code == 400


def test_camera_password_is_write_only(client, db, staff):
    stored = "rtsp://farm:s3cret@192.168.1.50/live"
    response = client.post("/api/livestreams", json=camera(stored, password="s3cret"), headers=staff)
    assert response.status_code == 201
    assert "s3cret" not in response.text
    shown = response.json()

    # Saving the form as it was shown must not strip the stored password
    response = client.put(
        f"/api/livestreams/{shown['id']}",
        json={"name": "Lambing barn", "stream_url": shown["stream_url"]}, headers=staff,
    )
    assert response.status_code == 200
    record = db.get(livestreams.Livestream, shown["id"])
    db.refresh(record)
    assert (record.stream_url, record.password, record.name) == (stored, "s3cret", "Lambing barn")


def test_websocket_accepts_staff_only(client, db, monkeypatch):
    for role, reason in ((UserRole.customer, "Not authorized"), (UserRole.user, "Livestream not found")):
        headers = bearer(make_user(db, role))
        with client.websocket_connect("/api/livestreams/999/stream") as websocket:
            websocket.send_json({"token": headers["Authorization"].split()[1]})
            with pytest.raises(WebSocketDisconnect) as closed:
                websocket.receive_text()
        assert closed.value.reason == reason
