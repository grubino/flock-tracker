"""Registration must never let a caller choose their own role."""
from app.models.user import User, UserRole
from app.services.auth import create_access_token, create_user


def _bearer(user: User) -> dict:
    token = create_access_token({"sub": user.email, "role": user.role.value})
    return {"Authorization": f"Bearer {token}"}


def _register(client, **extra):
    return client.post(
        "/api/auth/register",
        json={"email": "new@example.com", "name": "New Person", "password": "pw-1234567890", **extra},
    )


def test_register_defaults_to_customer(client, db):
    response = _register(client)
    assert response.status_code == 200
    assert response.json()["user"]["role"] == "customer"
    assert db.query(User).filter_by(email="new@example.com").one().role == UserRole.customer


def test_register_ignores_requested_admin_role(client, db):
    response = _register(client, role="admin")
    assert response.status_code == 200
    assert response.json()["user"]["role"] == "customer"
    assert db.query(User).filter_by(email="new@example.com").one().role == UserRole.customer


def test_register_ignores_requested_user_role(client, db):
    response = _register(client, role="user")
    assert response.status_code == 200
    assert response.json()["user"]["role"] == "customer"


def test_token_from_register_does_not_carry_elevated_role(client):
    token = _register(client, role="admin").json()["token"]
    me = client.get("/api/auth/me", headers={"Authorization": f"Bearer {token}"})
    assert me.status_code == 200
    assert me.json()["role"] == "customer"
    # ...and it is refused on admin-only endpoints
    assert client.get("/api/admin/users", headers={"Authorization": f"Bearer {token}"}).status_code == 403


def test_admin_can_still_promote_a_user(client, db):
    admin = create_user(db, "boss@example.com", "Boss", "pw-1234567890", role=UserRole.admin)
    new_id = _register(client).json()["user"]["id"]

    response = client.patch(
        f"/api/admin/users/{new_id}/role", json={"role": "user"}, headers=_bearer(admin)
    )
    assert response.status_code == 200
    assert response.json()["role"] == "user"


def test_customer_cannot_promote_themselves(client):
    body = _register(client).json()
    response = client.patch(
        f"/api/admin/users/{body['user']['id']}/role",
        json={"role": "admin"},
        headers={"Authorization": f"Bearer {body['token']}"},
    )
    assert response.status_code == 403
