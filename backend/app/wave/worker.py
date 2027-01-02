"""Sends queued expenses to Wave. The one part of the app that holds the Wave token.

flock-tracker-wave.service runs it under its own account:

    python -m app.wave.worker

The queue is the wave_records table, so a restart neither loses an expense nor sends one twice.
Its database role can see only the wave_* tables (systemd/wave-db-role.sql). Run one at a time.
"""
import logging
import os
import signal
import sys
import threading
from typing import Optional

import app.models  # noqa: F401  (the models refer to each other by name)
from app.database.database import SessionLocal
from app.models.wave import WaveAccount, WaveRecord, WaveState, WaveSync, utcnow
from app.wave import client

logger = logging.getLogger(__name__)

POLL_SECONDS = 3
RETRY_SECONDS = 30  # after something unexpected, such as the database being away


def mark_interrupted() -> None:
    """A row still "sending" was left by a stop in mid-air: Wave may or may not have it."""
    with SessionLocal() as db:
        db.query(WaveRecord).filter(WaveRecord.state == WaveState.SENDING).update({
            WaveRecord.state: WaveState.UNKNOWN,
            WaveRecord.error: "The worker stopped while sending this",
            WaveRecord.updated_at: utcnow(),
        })
        db.commit()


def _claim() -> Optional[tuple]:
    """Mark the oldest queued record as being sent, and commit that before anything leaves."""
    with SessionLocal() as db:
        found = db.query(WaveRecord.id).filter(WaveRecord.state == WaveState.QUEUED).order_by(WaveRecord.id).first()
        if found is None:
            return None
        claimed = db.query(WaveRecord).filter(
            WaveRecord.id == found.id, WaveRecord.state == WaveState.QUEUED
        ).update({WaveRecord.state: WaveState.SENDING, WaveRecord.updated_at: utcnow()})
        db.commit()
        if not claimed:  # taken back a moment ago
            return None
        record = db.get(WaveRecord, found.id)
        return record.id, record.payload["request"]


def send_one(token: str, business_id: str) -> bool:
    """Send one queued expense. False if there was none."""
    claimed = _claim()
    if claimed is None:
        return False
    record_id, request = claimed
    outcome = client.create_transaction(token, business_id, request)
    logger.info("Record %s: %s%s", record_id, outcome.state, f" ({outcome.error})" if outcome.error else "")
    values = {
        WaveRecord.state: WaveState(outcome.state),
        WaveRecord.error: outcome.error,
        WaveRecord.wave_transaction_id: outcome.transaction_id,
        WaveRecord.updated_at: utcnow(),
    }
    if outcome.state == "sent":
        values[WaveRecord.sent_at] = utcnow()
    with SessionLocal() as db:
        db.query(WaveRecord).filter(WaveRecord.id == record_id).update(values)
        db.commit()
    return True


def _sync_wanted() -> bool:
    with SessionLocal() as db:
        sync = db.get(WaveSync, 1)
        return bool(sync and sync.requested_at
                    and (not sync.finished_at or sync.finished_at < sync.requested_at))


def refresh_accounts(token: str, business_id: str) -> None:
    """Copy Wave's chart of accounts. How it went is left in wave_sync."""
    started = utcnow()
    error, found = None, []
    try:
        found = client.accounts(token, business_id)
    except client.WaveError as problem:
        error = str(problem)
        logger.warning("Could not read Wave's accounts: %s", error)
    with SessionLocal() as db:
        if error is None:
            existing = {a.id: a for a in db.query(WaveAccount)}
            for node in found:
                account = existing.pop(node["id"], None)
                if account is None:
                    account = WaveAccount(id=node["id"])
                    db.add(account)
                account.name = node["name"]
                account.type = node["type"]["value"]
                account.subtype = node["subtype"]["value"]
                account.currency = (node.get("currency") or {}).get("code")
                account.archived = node["isArchived"]
            for gone in existing.values():  # kept, as records and mappings may still name it
                gone.archived = True
        sync = db.get(WaveSync, 1)
        if sync is None:
            sync = WaveSync(id=1)
            db.add(sync)
        # Asked again while this was being read: finished_at stays older, and it is read once more
        sync.finished_at, sync.error = started, error
        db.commit()


def run_once(token: str, business_id: str) -> bool:
    """One turn of the loop. True if there may be more to do."""
    mark_interrupted()
    if _sync_wanted():
        refresh_accounts(token, business_id)
    return send_one(token, business_id)


def main() -> None:
    logging.basicConfig(level=logging.INFO, format="%(levelname)s - %(message)s")
    token, business_id = os.environ.get("WAVE_TOKEN"), os.environ.get("WAVE_BUSINESS_ID")
    if not token or not business_id:
        sys.exit("WAVE_TOKEN and WAVE_BUSINESS_ID must be set (scripts/setup-wave.sh)")

    stop = threading.Event()
    for sig in (signal.SIGTERM, signal.SIGINT):  # finishes what is in hand first
        signal.signal(sig, lambda *_: stop.set())

    first = True
    while not stop.is_set():
        try:
            if first:
                refresh_accounts(token, business_id)
                first = False
                logger.info("Ready")
            if not run_once(token, business_id):
                stop.wait(POLL_SECONDS)
        except Exception:
            logger.exception("Something went wrong; trying again shortly")
            stop.wait(RETRY_SECONDS)


if __name__ == "__main__":
    main()
