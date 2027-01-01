"""How long a login lasts, and what ends it early."""
import time
from datetime import timedelta

import jwt
import pytest
from fastapi.testclient import TestClient
from starlette.websockets import WebSocketDisconnect

from app.config import settings
from app.main import app
from app.models.user import UserRole
from app.services.auth import create_access_token, create_user

PASSWORD = "correct-horse-battery"
NEW_PASSWORD = "a-different-long-password"
TUNNEL_PORT = 8443
THIRTY_MINUTES = timedelta(minutes=30).total_seconds()
THIRTY_DAYS = timedelta(days=30).total_seconds()


@pytest.fixture
def app_client(client, monkeypatch):
    """The Android app's way in: the tunnel's own listener."""
    monkeypatch.setattr(settings, "tunnel_port", TUNNEL_PORT)
    return TestClient(app, base_url=f"http://testserver:{TUNNEL_PORT}")


@pytest.fixture
def staff_user(db):
    return create_user(db, "staff@example.com", "Staff", PASSWORD, role=UserRole.user)


def login(client, user, password=PASSWORD, **kwargs):
    response = client.post("/api/auth/login", json={"email": user.email, "password": password}, **kwargs)
    assert response.status_code == 200, response.text
    return response.json()["token"]


def bearer(token):
    return {"Authorization": f"Bearer {token}"}


def seconds_left(token):
    claims = jwt.decode(token, settings.secret_key, algorithms=["HS256"])
    return claims["exp"] - time.time()


def test_app_login_lasts_thirty_days(app_client, staff_user):
    token = login(app_client, staff_user)
    assert seconds_left(token) == pytest.approx(THIRTY_DAYS, abs=60)


def test_web_login_lasts_thirty_minutes(client, app_client, staff_user):
    assert seconds_left(login(client, staff_user)) == pytest.approx(THIRTY_MINUTES, abs=60)


def test_forwarding_headers_do_not_buy_a_longer_login(client, app_client, staff_user):
    token = login(client, staff_user, headers={"X-Forwarded-For": "203.0.113.7"})
    assert seconds_left(token) == pytest.approx(THIRTY_MINUTES, abs=60)


def test_renewing_in_the_app_starts_the_thirty_days_again(app_client, staff_user):
    nearly_over = create_access_token(
        jwt.decode(login(app_client, staff_user), settings.secret_key, algorithms=["HS256"]),
        expires_delta=timedelta(minutes=5),
    )
    response = app_client.post("/api/auth/refresh", headers=bearer(nearly_over))
    assert response.status_code == 200
    assert seconds_left(response.json()["access_token"]) == pytest.approx(THIRTY_DAYS, abs=60)


def test_password_reset_ends_earlier_logins(client, app_client, db, staff_user):
    admin = create_user(db, "boss@example.com", "Boss", PASSWORD, role=UserRole.admin)
    phone = login(app_client, staff_user)
    assert app_client.get("/api/auth/me", headers=bearer(phone)).status_code == 200

    response = client.post(
        f"/api/admin/users/{staff_user.id}/reset-password",
        json={"new_password": NEW_PASSWORD}, headers=bearer(login(client, admin)),
    )
    assert response.status_code == 200, response.text

    assert app_client.get("/api/auth/me", headers=bearer(phone)).status_code == 401
    assert app_client.post("/api/auth/refresh", headers=bearer(phone)).status_code == 401
    with client.websocket_connect("/api/livestreams/999/stream") as websocket:
        websocket.send_json({"token": phone})
        with pytest.raises(WebSocketDisconnect) as closed:
            websocket.receive_text()
    assert closed.value.reason == "Not authorized"

    again = login(app_client, staff_user, password=NEW_PASSWORD)
    assert app_client.get("/api/auth/me", headers=bearer(again)).status_code == 200


def test_token_without_a_password_stamp_is_refused(client, staff_user):
    """Tokens issued before this rule existed: sign in once more."""
    old = create_access_token({"sub": staff_user.email, "role": staff_user.role.value})
    assert client.get("/api/auth/me", headers=bearer(old)).status_code == 401
