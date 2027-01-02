#!/bin/bash
# Bring the live database up to this checkout's schema. Run before deploy.sh when a release adds
# columns. Only knows the step that adds the Wave tables, and stops on anything it did not expect.
#
#   sudo scripts/backup-db.sh && sudo scripts/migrate.sh
set -Eeuo pipefail
trap 'echo "ERROR: migration stopped at line $LINENO" >&2' ERR

REPO="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
ENV=/etc/flock-tracker/flock-tracker.env
ALEMBIC=/opt/flock-tracker/venv/bin/alembic
FROM=e1f2a3b4c5d6
TO=f2a3b4c5d6e7
fail() { echo "ERROR: $*" >&2; exit 1; }

[[ $EUID -eq 0 ]] || fail "Run with sudo"
[[ -x "$ALEMBIC" && -f "$ENV" ]] || fail "Set up the server first (scripts/install-server.sh)"

export DATABASE_URL SECRET_KEY PYTHONDONTWRITEBYTECODE=1 DEBUG=false  # DEBUG: a checkout's .env may say true
DATABASE_URL="$(sed -n 's/^DATABASE_URL=//p' "$ENV" | tail -n 1)"
SECRET_KEY="$(sed -n 's/^SECRET_KEY=//p' "$ENV" | tail -n 1)"
cd "$REPO/backend"

current="$("$ALEMBIC" current 2> /dev/null | awk '{print $1}')"
case "$current" in
    "$TO") echo "Already up to date" ;;
    "$FROM")
        "$ALEMBIC" upgrade "$TO"
        echo "Done: the database is at $TO" ;;
    *) fail "The database says it is at '${current:-nothing}', not $FROM. Nothing was changed." ;;
esac
