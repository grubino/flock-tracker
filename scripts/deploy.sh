#!/bin/bash
# Copy this checkout's server code to /opt/flock-tracker (owned by root, so the server cannot
# change its own code), install the exact tested libraries, and restart the server if it runs.
#
#   sudo scripts/deploy.sh
#
# Build the web pages first: cd frontend && npm run build
# DEST=/some/folder builds a release there instead, without touching services (for testing).
set -euo pipefail
umask 022

REPO="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
DEST="${DEST:-/opt/flock-tracker}"
UPLOADS="${UPLOADS:-/var/lib/flock-tracker/uploads}"
SERVICE=flock-tracker
APK=frontend/android/app/build/outputs/apk/debug/app-debug.apk

if [[ ! -f "$REPO/backend/static/index.html" ]]; then
    echo "Build the web pages first: cd $REPO/frontend && npm run build" >&2
    exit 1
fi
if [[ "$DEST" == /opt/flock-tracker && $EUID -ne 0 ]]; then
    echo "Run with sudo" >&2
    exit 1
fi

owner=()
[[ $EUID -ne 0 ]] || owner=(--chown=root:root)

units=()
if [[ "$DEST" == /opt/flock-tracker ]]; then
    # Stopping the server stops the tunnel too. The AI worker runs from the same code and
    # libraries, as does the Wave worker. Bring back whichever of the four were running.
    for unit in "$SERVICE" "$SERVICE-ngrok" "$SERVICE-ai" "$SERVICE-wave"; do
        ! systemctl is-active --quiet "$unit" || units+=("$unit")
    done
    if (( ${#units[@]} )); then
        systemctl stop "${units[@]}"
        trap 'systemctl start "${units[@]}"' EXIT   # also after a failure
    fi
fi

install -d -m 755 "$DEST" "$DEST/backend"
for part in app generated static alembic; do
    rsync -rlt --delete --chmod=D755,F644 "${owner[@]}" --exclude=__pycache__ \
        "$REPO/backend/$part/" "$DEST/backend/$part/"
done
rsync -lt --chmod=F644 "${owner[@]}" \
    "$REPO/backend/run.py" "$REPO/backend/alembic.ini" "$REPO/backend/requirements.lock" "$DEST/backend/"
# The server writes under ./uploads; that is the one place it may write
ln -sfn "$UPLOADS" "$DEST/backend/uploads"
# Offered for download to phones on the LAN
[[ ! -f "$REPO/$APK" ]] || install -D -m 644 "$REPO/$APK" "$DEST/$APK"

# Rebuild the Python environment only when the list of libraries changed
if ! cmp -s "$DEST/backend/requirements.lock" "$DEST/venv/installed.lock"; then
    python3 -m venv --clear "$DEST/venv"
    "$DEST/venv/bin/python" -m pip install -q -r "$DEST/backend/requirements.lock"
    cp "$DEST/backend/requirements.lock" "$DEST/venv/installed.lock"
fi
[[ ! -x "$DEST/venv/bin/python" ]] || "$DEST/venv/bin/python" -m compileall -q "$DEST/backend/app" "$DEST/backend/generated"

echo "Deployed to $DEST${units[*]:+, restarting ${units[*]}}"
