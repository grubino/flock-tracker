#!/bin/bash
# Go back to the old setup. Turns the tunnel off first: the old server is not safe to expose.
#
#   sudo scripts/rollback.sh
#
# The old server runs from the old checkout with the old Python environment, so this works
# only while that checkout has not been updated to the hardened code.
set -euo pipefail

if [[ $EUID -ne 0 || -z "${SUDO_USER:-}" || "$SUDO_USER" == root ]]; then
    echo "Run with sudo from your own account" >&2
    exit 1
fi
OWNER_GROUP="$(id -gn "$SUDO_USER")"
OLD="${OLD:-$(getent passwd "$SUDO_USER" | cut -d: -f6)/flock-tracker}"

systemctl disable --now flock-tracker-ngrok 2> /dev/null || true
systemctl disable --now flock-tracker-wave 2> /dev/null || true
systemctl disable --now flock-tracker

# Files added since the switch have database rows, so the old server needs them too
rsync -rlt --ignore-existing --chown="$SUDO_USER:$OWNER_GROUP" --chmod=D775,F664 \
    /var/lib/flock-tracker/uploads/ "$OLD/backend/uploads/"

systemctl enable --now redis-flock-tracker flock-tracker-backend flock-tracker-celery
echo "Back on the old setup. It runs as root with debug mode on: keep the tunnel off."
