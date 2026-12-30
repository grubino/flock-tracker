#!/bin/bash
# Back up the PostgreSQL database and the uploaded files. Keeps the last 14 of each.
#
# Optional environment:
#   DATABASE_URL  defaults to the value in ../.env
#   BACKUP_DIR    defaults to ../backups
#   UPLOADS_DIR   defaults to /var/lib/flock-tracker/uploads if deployed, else ../backend/uploads

set -euo pipefail
umask 077

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ROOT_DIR="$(dirname "$SCRIPT_DIR")"
ENV_FILE="$ROOT_DIR/.env"
BACKUP_DIR="${BACKUP_DIR:-$ROOT_DIR/backups}"
KEEP=14
TIMESTAMP=$(date +"%Y%m%d_%H%M%S")

if [[ -z "${UPLOADS_DIR:-}" ]]; then
    UPLOADS_DIR=/var/lib/flock-tracker/uploads
    [[ -d "$UPLOADS_DIR" ]] || UPLOADS_DIR="$ROOT_DIR/backend/uploads"
fi

# Load DATABASE_URL from .env if not already set
if [[ -z "${DATABASE_URL:-}" && -f "$ENV_FILE" ]]; then
    DATABASE_URL=$(sed -n 's/^DATABASE_URL=//p' "$ENV_FILE" | tail -n 1)
fi

if [[ -z "${DATABASE_URL:-}" ]]; then
    echo "ERROR: DATABASE_URL is not set" >&2
    exit 1
fi

mkdir -p "$BACKUP_DIR"

DB_FILE="$BACKUP_DIR/flock_tracker_$TIMESTAMP.dump"
UPLOADS_FILE="$BACKUP_DIR/uploads_$TIMESTAMP.tar.gz"
# Write under a temporary name so a failed run never looks like a good backup.
trap 'rm -f -- "$DB_FILE.partial" "$UPLOADS_FILE.partial"' EXIT

pg_dump --format=custom --no-password "$DATABASE_URL" > "$DB_FILE.partial"
mv -- "$DB_FILE.partial" "$DB_FILE"
echo "Backup saved: $DB_FILE"

tar -czf "$UPLOADS_FILE.partial" -C "$(dirname "$UPLOADS_DIR")" "$(basename "$UPLOADS_DIR")"
mv -- "$UPLOADS_FILE.partial" "$UPLOADS_FILE"
echo "Backup saved: $UPLOADS_FILE"

# Timestamps sort by name, so the newest are last.
prune() {
    find "$BACKUP_DIR" -maxdepth 1 -type f -name "$1" -print0 | sort -z | head -z -n "-$KEEP" | xargs -0 -r rm --
}
prune 'flock_tracker_*.dump'
prune 'uploads_*.tar.gz'
