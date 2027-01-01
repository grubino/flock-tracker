"""Completion endpoints live under /care-schedules/completions and must not be
swallowed by the /care-schedules/{schedule_id} route."""
from datetime import datetime, timedelta, timezone

from app.models.care_schedule import CareSchedule
from app.models.user import UserRole
from app.services.auth import create_access_token, create_user


def _auth(db) -> dict:
    user = create_user(db, "worker@example.com", "Worker", "pw-12345", role=UserRole.user)
    token = create_access_token({"sub": user.email, "role": user.role.value})
    return {"Authorization": f"Bearer {token}"}


def _schedule(client, headers) -> int:
    due = (datetime.utcnow() - timedelta(days=2)).isoformat()
    response = client.post(
        "/api/care-schedules",
        json={
            "title": "Hoof trim",
            "care_type": "HOOF_TRIM",
            "recurrence_type": "MONTHLY",
            "start_date": due,
            "next_due_date": due,
        },
        headers=headers,
    )
    assert response.status_code == 200, response.text
    return response.json()["id"]


def _complete(client, headers, schedule_id: int) -> dict:
    now = datetime.utcnow().isoformat()
    response = client.post(
        "/api/care-schedules/completions",
        json={"schedule_id": schedule_id, "scheduled_date": now, "completed_date": now, "notes": "all done"},
        headers=headers,
    )
    assert response.status_code == 200, response.text
    return response.json()


def test_list_completions_is_not_treated_as_a_schedule_id(client, db):
    headers = _auth(db)
    schedule_id = _schedule(client, headers)
    created = _complete(client, headers, schedule_id)

    response = client.get("/api/care-schedules/completions", headers=headers)

    assert response.status_code == 200, response.text
    assert [c["id"] for c in response.json()] == [created["id"]]


def test_list_completions_filters_by_schedule(client, db):
    headers = _auth(db)
    first, second = _schedule(client, headers), _schedule(client, headers)
    _complete(client, headers, first)
    kept = _complete(client, headers, second)

    response = client.get(f"/api/care-schedules/completions?schedule_id={second}", headers=headers)

    assert [c["id"] for c in response.json()] == [kept["id"]]


def test_completion_by_id_update_and_delete(client, db):
    headers = _auth(db)
    created = _complete(client, headers, _schedule(client, headers))
    url = f"/api/care-schedules/completions/{created['id']}"

    assert client.get(url, headers=headers).json()["notes"] == "all done"
    assert client.put(url, json={"notes": "changed"}, headers=headers).json()["notes"] == "changed"
    assert client.delete(url, headers=headers).status_code == 204
    assert client.get(url, headers=headers).status_code == 404


def test_schedule_routes_still_work(client, db):
    headers = _auth(db)
    schedule_id = _schedule(client, headers)

    assert client.get(f"/api/care-schedules/{schedule_id}", headers=headers).json()["title"] == "Hoof trim"
    assert client.get("/api/care-schedules/upcoming", headers=headers).status_code == 200
    assert client.get("/api/care-schedules/overdue", headers=headers).status_code == 200
    assert client.get("/api/care-schedules/summary", headers=headers).status_code == 200
    assert client.get("/api/care-schedules/9999", headers=headers).status_code == 404


def test_upcoming_tasks_when_the_database_returns_zoned_dates(client, db):
    """The live PostgreSQL columns have a time zone, so dates come back with one. SQLite, used here,
    drops it, so the zone is put on by hand."""
    headers = _auth(db)
    schedule = db.get(CareSchedule, _schedule(client, headers))
    # Not flushed, so this is the value the server's query hands back
    schedule.next_due_date = datetime.now(timezone.utc) + timedelta(days=2, hours=1)

    response = client.get("/api/care-schedules/upcoming", headers=headers)

    assert response.status_code == 200, response.text
    assert [(t["status"], t["days_until_due"]) for t in response.json()] == [("PENDING", 2)]
