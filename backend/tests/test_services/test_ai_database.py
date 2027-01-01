"""systemd/ai-db-roles.sql on a real PostgreSQL, and the worker's code running under those roles.

Skipped unless AI_ROLES_TEST_URL names a superuser connection to a throwaway server:

    AI_ROLES_TEST_URL=postgresql://postgres:postgres@localhost:5432/postgres pytest

It makes a database of its own. The two roles belong to the whole server, so it also refuses
a server that has them already, to leave a working installation's passwords alone.
"""
import os
import subprocess
import uuid
from datetime import datetime
from pathlib import Path

import psycopg2
import pytest
from sqlalchemy import create_engine, text
from sqlalchemy.engine import make_url
from sqlalchemy.orm import sessionmaker

from app.ai import questions, worker
from app.ai.receipts import Reading
from app.database.database import Base
from app.models import (
    Animal, AnimalType, BatchItemStatus, BatchReceiptItem, BatchReceiptUpload, BatchStatus, Receipt, User,
)

ADMIN_URL = os.environ.get("AI_ROLES_TEST_URL")
ROLES_SQL = (Path(__file__).parents[3] / "systemd" / "ai-db-roles.sql").read_text()

pytestmark = pytest.mark.skipif(not ADMIN_URL, reason="AI_ROLES_TEST_URL is not set")


def run_roles_sql(url):
    variables = "\\set ai_password 'ai-test-password'\n\\set query_password 'query-test-password'\n"
    subprocess.run(
        ["psql", "-X", "-q", "-v", "ON_ERROR_STOP=1", url], input=variables + ROLES_SQL,
        text=True, check=True, capture_output=True,
    )


@pytest.fixture(scope="module")
def database():
    admin = psycopg2.connect(ADMIN_URL)
    admin.autocommit = True
    cursor = admin.cursor()
    cursor.execute("SELECT 1 FROM pg_roles WHERE rolname IN ('flock_ai', 'flock_ai_ro')")
    if cursor.fetchone():
        pytest.skip("This server has the AI roles already; use a throwaway one")
    name = f"flock_ai_test_{uuid.uuid4().hex[:8]}"
    cursor.execute(f"CREATE DATABASE {name}")
    url = make_url(ADMIN_URL).set(database=name)
    owner = create_engine(url)
    try:
        Base.metadata.create_all(owner)
        plain = url.render_as_string(hide_password=False)
        run_roles_sql(plain)
        run_roles_sql(plain)  # a second run must be harmless
        yield {
            "owner": sessionmaker(bind=owner),
            "ai": url.set(username="flock_ai", password="ai-test-password").render_as_string(hide_password=False),
            "ro": url.set(username="flock_ai_ro", password="query-test-password").render_as_string(hide_password=False),
        }
    finally:
        owner.dispose()
        cursor.execute(f"DROP DATABASE {name} WITH (FORCE)")
        cursor.execute("DROP ROLE IF EXISTS flock_ai")
        cursor.execute("DROP ROLE IF EXISTS flock_ai_ro")
        admin.close()


@pytest.fixture(scope="module")
def farm(database):
    with database["owner"]() as db:
        db.add_all([Animal(tag_number=f"S{n}", animal_type=AnimalType.SHEEP, name="Dot" if n == 0 else None)
                    for n in range(300)])
        db.commit()
    return database


def test_questions_can_read_the_farm(farm):
    result = questions.run_sql("SELECT name FROM animals WHERE name LIKE 'D%' AND animal_type = 'SHEEP'", farm["ro"])
    assert result == {"columns": ["name"], "rows": [["Dot"]], "more_rows_not_shown": False}


def test_a_large_result_is_cut_off(farm):
    result = questions.run_sql("SELECT a.id FROM animals a, animals b, animals c", farm["ro"])
    assert len(result["rows"]) == questions.MAX_ROWS and result["more_rows_not_shown"]


def test_a_query_runs_read_only_with_a_time_limit(farm):
    result = questions.run_sql(
        "SELECT current_setting('transaction_read_only'), current_setting('statement_timeout'), "
        "current_setting('temp_file_limit'), current_user", farm["ro"])
    assert result["rows"] == [["on", "10s", "256MB", "flock_ai_ro"]]


@pytest.mark.parametrize("query", [
    "SELECT * FROM users",
    "SELECT * FROM livestreams",
    "SELECT * FROM orders",
    "SELECT * FROM receipts",
    "SELECT rolpassword FROM pg_authid",
    "WITH gone AS (DELETE FROM animals RETURNING id) SELECT * FROM gone",
    "SELECT lo_create(0)",
    "SELECT pg_read_file('/etc/passwd')",
])
def test_queries_the_database_refuses(farm, query):
    with pytest.raises(questions.QueryError):
        questions.run_sql(query, farm["ro"])


@pytest.mark.parametrize("statement", [
    "DELETE FROM animals", "UPDATE animals SET name = 'x'", "CREATE TABLE t (x int)", "SELECT * FROM users",
])
def test_the_grants_hold_even_in_a_read_write_transaction(farm, statement):
    """The real boundary: it does not depend on any check in the program."""
    connection = psycopg2.connect(farm["ro"])
    try:
        cursor = connection.cursor()
        cursor.execute("SET TRANSACTION READ WRITE")
        with pytest.raises(psycopg2.errors.InsufficientPrivilege):
            cursor.execute(statement)
    finally:
        connection.close()


def test_the_worker_can_record_readings_and_nothing_else(database, monkeypatch):
    with database["owner"]() as db:
        user = User(email="a@example.com", name="a")
        receipts = [Receipt(filename="r.jpg", file_type="image/jpeg", file_data=b"x") for _ in range(2)]
        db.add_all([user, *receipts])
        db.flush()
        batch = BatchReceiptUpload(batch_id="b", user_id=user.id, total_count=1, ocr_engine="ai")
        db.add(batch)
        db.flush()
        item = BatchReceiptItem(batch_upload_id=batch.id, receipt_id=receipts[1].id, filename="r.jpg")
        db.add(item)
        db.commit()
        single, item_id, batch_id = receipts[0].id, item.id, batch.id

    engine = create_engine(database["ai"])
    monkeypatch.setattr(worker, "SessionLocal", sessionmaker(bind=engine, autoflush=False))
    monkeypatch.setattr(worker, "read_receipt", lambda data, vendors: Reading({"amount": "5.00"}, None))

    assert worker.read_one(single)["success"]
    worker.read_batch_item(item_id)

    with database["owner"]() as db:
        assert db.get(Receipt, single).extracted_data["amount"] == "5.00"
        assert db.get(BatchReceiptItem, item_id).status == BatchItemStatus.COMPLETED
        assert db.get(BatchReceiptUpload, batch_id).status == BatchStatus.COMPLETED
    for statement in (
        "SELECT * FROM users",
        "DELETE FROM receipts",
        "UPDATE receipts SET file_data = NULL",
        "INSERT INTO vendors (name) VALUES ('x')",
        "INSERT INTO expenses (category, amount, description, expense_date) VALUES ('FEED', 1, 'x', now())",
    ):
        with engine.connect() as connection, pytest.raises(Exception, match="permission denied"):
            connection.execute(text(statement))
    engine.dispose()
