"""The worker against a stand-in for Wave on this machine."""
import json
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

import pytest
from sqlalchemy.orm import sessionmaker

from app.models.wave import WaveAccount, WaveRecord, WaveState, WaveSync, utcnow
from app.wave import client, worker

REQUEST = {"externalId": "ext-1", "date": "2027-01-05", "description": "Pellets"}


def created(ok=True, errors=None):
    return {"data": {"moneyTransactionCreate": {
        "didSucceed": ok, "inputErrors": errors, "transaction": {"id": "t-1"} if ok else None}}}


class FakeWave:
    def __init__(self):
        self.status, self.body, self.delay, self.received = 200, created(), 0, []


@pytest.fixture
def fake(monkeypatch):
    wave = FakeWave()

    class Handler(BaseHTTPRequestHandler):
        def log_message(self, *args):
            pass

        def do_GET(self):
            wave.received.append("followed a redirect")

        def do_POST(self):
            sent = json.loads(self.rfile.read(int(self.headers["Content-Length"])))
            wave.received.append((self.headers["Authorization"], sent["variables"]))
            time.sleep(wave.delay)
            body = wave.body(sent) if callable(wave.body) else wave.body
            if body is None:
                return  # hang up without answering
            try:
                self.send_response(wave.status)
                self.send_header("Location", "/elsewhere")
                self.end_headers()
                self.wfile.write(json.dumps(body).encode())
            except OSError:
                pass

    server = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
    threading.Thread(target=server.serve_forever, daemon=True).start()
    monkeypatch.setattr(client, "URL", f"http://127.0.0.1:{server.server_port}/graphql")
    yield wave
    server.shutdown()
    server.server_close()


@pytest.fixture
def database(db, monkeypatch):
    monkeypatch.setattr(worker, "SessionLocal", sessionmaker(bind=db.get_bind()))
    return db


def queue(db, state=WaveState.QUEUED, external_id="ext-1"):
    record = WaveRecord(expense_id=None, state=state, external_id=external_id,
                        payload={"request": {**REQUEST, "externalId": external_id}, "facts": {}})
    db.add(record)
    db.commit()
    return record


def after(db, record):
    db.expire_all()
    return db.get(WaveRecord, record.id)


def test_an_accepted_expense_is_marked_sent(database, fake):
    record = queue(database)
    assert worker.send_one("token", "business") is True
    done = after(database, record)
    assert (done.state, done.wave_transaction_id, done.error) == (WaveState.SENT, "t-1", None)
    assert done.sent_at is not None
    assert fake.received == [("Bearer token", {"input": {**REQUEST, "businessId": "business"}})]
    assert worker.send_one("token", "business") is False
    assert len(fake.received) == 1


@pytest.mark.parametrize("status, body, state", [
    (200, created(False, [{"path": ["input", "date"], "message": "Bad date", "code": "INVALID"}]), "failed"),
    (200, created(False, [{"path": ["input", "externalId"], "code": "INVALID",
                           "message": "A transaction with the same externalId already exists."}]), "sent"),
    (200, {"errors": [{"message": "no", "extensions": {"code": "UNAUTHENTICATED"}}],
           "data": {"moneyTransactionCreate": None}}, "failed"),
    (200, {"errors": [{"message": "boom", "extensions": {"code": "INTERNAL_SERVER_ERROR"}}]}, "unknown"),
    (400, {"errors": [{"message": "bad", "extensions": {"code": "VARIABLE_VALUE"}}]}, "failed"),
    (401, "no", "failed"),
    (500, {"errors": []}, "unknown"),
    (302, {}, "unknown"),
    (200, None, "unknown"),
])
def test_what_each_answer_means(database, fake, status, body, state):
    fake.status, fake.body = status, body
    record = queue(database)
    worker.send_one("token", "business")
    assert after(database, record).state == WaveState(state)
    assert len(fake.received) == 1  # once only, and no redirect followed


def test_a_slow_answer_leaves_it_unknown(database, fake, monkeypatch):
    monkeypatch.setattr(client, "TIMEOUT", 0.2)
    fake.delay = 0.6
    record = queue(database)
    worker.send_one("token", "business")
    assert after(database, record).state == WaveState.UNKNOWN


def test_no_connection_means_wave_does_not_have_it(database, monkeypatch):
    monkeypatch.setattr(client, "URL", "http://127.0.0.1:1/graphql")
    record = queue(database)
    worker.send_one("token", "business")
    assert after(database, record).state == WaveState.FAILED


def test_what_was_being_sent_at_a_crash_is_not_sent_again(database, fake):
    record = queue(database, state=WaveState.SENDING)
    assert worker.run_once("token", "business") is False
    assert after(database, record).state == WaveState.UNKNOWN
    assert fake.received == []


def account(id, name, archived=False):
    return {"node": {"id": id, "name": name, "isArchived": archived, "type": {"value": "ASSET"},
                     "subtype": {"value": "CASH_AND_BANK"}, "currency": {"code": "USD"}}}


def test_accounts_are_copied_when_asked(database, fake):
    database.add(WaveAccount(id="old", name="Closed", type="ASSET", subtype="X"))
    database.add(WaveSync(id=1, requested_at=utcnow()))
    database.commit()
    fake.body = lambda sent: {"data": {"business": {"accounts": {
        "pageInfo": {"totalPages": 2},
        "edges": [account(f"a{sent['variables']['page']}", "Cash")]}}}}

    worker.run_once("token", "business")
    worker.run_once("token", "business")

    database.expire_all()
    assert {a.id: a.archived for a in database.query(WaveAccount)} == {"old": True, "a1": False, "a2": False}
    assert database.get(WaveSync, 1).error is None
    assert len(fake.received) == 2  # two pages, read once


def test_a_failed_refresh_keeps_the_accounts_and_says_why(database, fake):
    database.add(WaveAccount(id="a", name="Cash", type="ASSET", subtype="X", archived=False))
    database.commit()
    fake.body = {"errors": [{"message": "authentication expired"}]}
    worker.refresh_accounts("token", "business")
    database.expire_all()
    assert database.get(WaveAccount, "a").archived is False
    assert "authentication expired" in database.get(WaveSync, 1).error
