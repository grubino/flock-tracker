"""systemd/wave-db-role.sql and expense dates on a real PostgreSQL.

Skipped unless AI_ROLES_TEST_URL names a superuser connection to a throwaway server, as for
test_ai_database.py. It refuses a server that has the role already, to leave a working
installation's password alone.
"""
import os
import subprocess
import uuid
from datetime import datetime, timezone
from pathlib import Path

import psycopg2
import pytest
from sqlalchemy import create_engine, text
from sqlalchemy.engine import make_url
from sqlalchemy.orm import sessionmaker

from app.database.database import Base
from app.models import Expense, ExpenseCategory, WaveAccount, WaveRecord, WaveState, WaveSync
from app.models.wave import utcnow
from app.services import wave
from app.wave import client, worker

ADMIN_URL = os.environ.get("AI_ROLES_TEST_URL")
ROLE_SQL = (Path(__file__).parents[3] / "systemd" / "wave-db-role.sql").read_text()

pytestmark = pytest.mark.skipif(not ADMIN_URL, reason="AI_ROLES_TEST_URL is not set")


@pytest.fixture(scope="module")
def database():
    admin = psycopg2.connect(ADMIN_URL)
    admin.autocommit = True
    cursor = admin.cursor()
    cursor.execute("SELECT 1 FROM pg_roles WHERE rolname = 'flock_wave'")
    if cursor.fetchone():
        pytest.skip("This server has the Wave role already; use a throwaway one")
    name = f"flock_wave_test_{uuid.uuid4().hex[:8]}"
    cursor.execute(f"CREATE DATABASE {name}")
    url = make_url(ADMIN_URL).set(database=name)
    owner = create_engine(url)
    try:
        Base.metadata.create_all(owner)
        sql = "\\set wave_password 'wave-test-password'\n" + ROLE_SQL
        for _ in range(2):  # a second run must be harmless
            subprocess.run(
                ["psql", "-X", "-q", "-v", "ON_ERROR_STOP=1", url.render_as_string(hide_password=False)],
                input=sql, text=True, check=True, capture_output=True,
            )
        role = create_engine(url.set(username="flock_wave", password="wave-test-password"))
        yield {"owner": owner, "role": role}
        role.dispose()
    finally:
        owner.dispose()
        cursor.execute(f"DROP DATABASE {name} WITH (FORCE)")
        cursor.execute("DROP ROLE IF EXISTS flock_wave")
        admin.close()


def test_the_worker_works_under_its_role(database, monkeypatch):
    owner = sessionmaker(bind=database["owner"])
    with owner() as db:
        db.add(WaveRecord(expense_id=1, state=WaveState.QUEUED, external_id="e1",
                          payload={"request": {"externalId": "e1"}, "facts": {}}))
        db.add(WaveSync(id=1, requested_at=utcnow()))
        db.commit()

    monkeypatch.setattr(worker, "SessionLocal", sessionmaker(bind=database["role"], autoflush=False))
    monkeypatch.setattr(client, "create_transaction", lambda *args: client.Outcome("sent", transaction_id="t"))
    monkeypatch.setattr(client, "accounts", lambda *args: [{
        "id": "a", "name": "Cash", "isArchived": False, "type": {"value": "ASSET"},
        "subtype": {"value": "CASH_AND_BANK"}, "currency": {"code": "USD"}}])

    assert worker.run_once("token", "business") is True

    with owner() as db:
        assert db.query(WaveRecord).one().state == WaveState.SENT
        assert db.get(WaveAccount, "a").name == "Cash"
        assert db.get(WaveSync, 1).finished_at is not None


@pytest.mark.parametrize("statement", [
    "SELECT * FROM expenses",
    "SELECT * FROM users",
    "SELECT * FROM payment_accounts",
    "UPDATE wave_records SET payload = '{}'",
    "UPDATE wave_records SET external_id = 'x'",
    "INSERT INTO wave_records (state, external_id, payload) VALUES ('QUEUED', 'x', '{}')",
    "DELETE FROM wave_records",
    "UPDATE wave_category_map SET wave_account_id = 'x'",
])
def test_what_the_role_cannot_do(database, statement):
    with database["role"].connect() as connection, pytest.raises(Exception, match="permission denied"):
        connection.execute(text(statement))


@pytest.mark.parametrize("column", ["timestamp without time zone", "timestamp with time zone"])
@pytest.mark.parametrize("zone", ["UTC", "America/Denver", "Pacific/Auckland"])
def test_the_day_entered_is_the_day_sent(database, column, zone):
    """The forms send midnight UTC. The live database has time-zone columns where the models do not."""
    with database["owner"].connect() as connection:
        transaction = connection.begin()
        connection.execute(text(f"ALTER TABLE expenses ALTER COLUMN expense_date TYPE {column}"))
        connection.execute(text(f"SET LOCAL TIME ZONE '{zone}'"))
        db = sessionmaker(bind=connection, join_transaction_mode="create_savepoint")()
        db.add(Expense(category=ExpenseCategory.FEED, amount=1, description="x",
                       expense_date=datetime(2027, 1, 5, tzinfo=timezone.utc)))
        db.flush()
        db.expire_all()
        stored = db.query(Expense.expense_date).scalar()
        day = wave.calendar_day(stored)
        db.close()
        transaction.rollback()
    # Without a time zone, PostgreSQL stores the database's local time, which the app then shows
    # too. Only then can the day differ from the one entered: west of UTC it is the day before.
    expected = "2027-01-04" if column.endswith("without time zone") and zone == "America/Denver" else "2027-01-05"
    assert day == expected
