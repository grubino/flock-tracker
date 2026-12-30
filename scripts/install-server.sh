#!/bin/bash
# Set up the sandboxed server, then switch over to it. Safe to run again.
#
#   sudo scripts/install-server.sh
#
# The old setup (unit files, Python environment, .env, uploads) stays as it is, and
# scripts/rollback.sh goes back to it. OLD=/path/to/checkout if it is not ~/flock-tracker.
set -euo pipefail
umask 022

REPO="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
if [[ $EUID -ne 0 || -z "${SUDO_USER:-}" || "$SUDO_USER" == root ]]; then
    echo "Run with sudo from your own account" >&2
    exit 1
fi
OWNER_GROUP="$(id -gn "$SUDO_USER")"   # runs the backups, so may read the uploads
OLD="${OLD:-$(getent passwd "$SUDO_USER" | cut -d: -f6)/flock-tracker}"
ETC=/etc/flock-tracker
DATA=/var/lib/flock-tracker
TUNNEL_PORT=8443

fail() { echo "ERROR: $*" >&2; exit 1; }
value() { sed -n "s/^$1=//p" "$OLD/.env" | tail -n 1; }
db() { sudo -u postgres psql -X -At "$@"; }

# --- Check everything needed is here before changing anything
for command in nft rsync python3 ffmpeg curl psql; do
    command -v "$command" > /dev/null || fail "$command is not installed"
done
python3 -c 'import ensurepip' 2> /dev/null || fail "python3-venv is not installed"
for file in "$OLD/.env" "$OLD/backend/certs/cert.pem" "$OLD/backend/certs/key.pem"; do
    [[ -f "$file" ]] || fail "$file not found (set OLD=/path/to/the/live/checkout)"
done
[[ -f "$REPO/backend/static/index.html" ]] || fail "Build the web pages first: cd $REPO/frontend && npm run build"
[[ -n "$(value DATABASE_URL)" ]] || fail "No DATABASE_URL in $OLD/.env"
SECRET_KEY="$(value SECRET_KEY)"
[[ ${#SECRET_KEY} -ge 32 ]] || fail "No strong SECRET_KEY in $OLD/.env"

# --- Accounts that cannot log in or use sudo
for account in flocktracker flocktunnel; do
    id "$account" &> /dev/null ||
        useradd --system --user-group --no-create-home --home-dir "$DATA" --shell /usr/sbin/nologin "$account"
done

# --- Settings, certificate and uploads
install -d -m 755 "$ETC" "$DATA"
install -d -m 750 -o root -g flocktracker "$ETC/tls"
install -m 640 -o root -g flocktracker "$OLD/backend/certs/cert.pem" "$OLD/backend/certs/key.pem" "$ETC/tls/"
install -d -m 2750 -o flocktracker -g "$OWNER_GROUP" "$DATA/uploads"

if [[ ! -f "$ETC/flock-tracker.env" ]]; then
    install -m 640 -o root -g flocktracker /dev/null "$ETC/flock-tracker.env"
    cat > "$ETC/flock-tracker.env" <<SETTINGS
# Settings for flock-tracker.service. After a change: sudo systemctl restart flock-tracker
DATABASE_URL=$(value DATABASE_URL)
REDIS_URL=redis://127.0.0.1:6379/0
SECRET_KEY=$SECRET_KEY
HOST=0.0.0.0
PORT=443
TUNNEL_PORT=$TUNNEL_PORT
SSL_CERTFILE=$ETC/tls/cert.pem
SSL_KEYFILE=$ETC/tls/key.pem
DEBUG=false
# The Android app, and the address the LAN web pages are built to call
CORS_ORIGINS=https://localhost,https://flock-tracker
SETTINGS
fi

# --- Network limits. The only place off this machine the server may connect to is a camera.
if [[ ! -f "$ETC/firewall.nft" ]]; then
    url="$(value DATABASE_URL)"
    name="${url##*/}"
    cameras="$(db -d "${name%%\?*}" -c 'select stream_url from livestreams' |
        sed -nE 's#^[a-z]+://([^/@]*@)?(([0-9]{1,3}\.){3}[0-9]{1,3})([:/?].*)?$#\2#p' | sort -u | paste -sd, -)" || cameras=
    rule='# No camera address was found. To allow one: ip daddr 192.0.2.10 accept'
    [[ -z "$cameras" ]] || rule="ip daddr { $cameras } accept comment \"cameras\""
    sed -e "s|@CAMERA_RULE@|$rule|" -e "s|@TUNNEL_PORT@|$TUNNEL_PORT|g" \
        "$REPO/systemd/flock-tracker.nft.in" > "$ETC/firewall.nft"
    echo "Cameras the server may reach: ${cameras:-none} (edit $ETC/firewall.nft to change)"
fi
nft -c -f "$ETC/firewall.nft" || fail "$ETC/firewall.nft has an error"

# --- Services and code
install -m 644 "$REPO/systemd/flock-tracker.service" "$REPO/systemd/flock-tracker-firewall.service" \
    /etc/systemd/system/
# The tunnel's unit is first installed by setup-tunnel.sh; keep it up to date after that
[[ ! -f /etc/systemd/system/flock-tracker-ngrok.service ]] ||
    install -m 644 "$REPO/systemd/flock-tracker-ngrok.service" /etc/systemd/system/
systemctl daemon-reload
systemctl enable --now flock-tracker-firewall
systemctl reload flock-tracker-firewall   # if it was already on, load the file as it is now
"$REPO/scripts/deploy.sh"

# --- Switch over
if systemctl is-enabled --quiet flock-tracker; then
    echo "Already switched over."
    # The old services must not start at boot in the new one's place
    systemctl disable flock-tracker-backend flock-tracker-celery 2> /dev/null || true
else
    read -rp "Stop the old server and start the sandboxed one now? [y/N] " answer
    if [[ "$answer" != [yY] ]]; then
        echo "Not switched. Run this again when ready."
        exit 0
    fi
    systemctl disable --now flock-tracker-backend flock-tracker-celery
    # Copied while nothing is writing to either folder
    rsync -rlt "$OLD/backend/uploads/" "$DATA/uploads/"
    chown -R "flocktracker:$OWNER_GROUP" "$DATA/uploads"
    chmod -R u=rwX,g=rX,o= "$DATA/uploads"
    find "$DATA/uploads" -type d -exec chmod g+s {} +
    systemctl enable --now flock-tracker

    for _ in $(seq 30); do
        curl -ksf --max-time 2 https://localhost/health > /dev/null && break
        sleep 1
    done
    if ! curl -ksf --max-time 2 https://localhost/health > /dev/null; then
        journalctl -u flock-tracker -n 40 --no-pager
        echo "The sandboxed server did not come up. Going back to the old one." >&2
        "$REPO/scripts/rollback.sh"
        exit 1
    fi
    echo "Switched. Now run: sudo $REPO/scripts/check-server.sh"
fi

# --- PostgreSQL has no reason to listen on the network
listen="$(db -c 'show listen_addresses')"
if [[ "$listen" != localhost ]]; then
    others="$(db -c "select distinct host(client_addr) from pg_stat_activity
                     where client_addr is not null and not client_addr <<= '127.0.0.0/8' and client_addr <> '::1'")"
    echo
    echo "PostgreSQL listens on '$listen'. Clients from elsewhere right now: ${others:-none}"
    echo "Say no if anything on another machine or in a container uses this database."
    read -rp "Limit PostgreSQL to this machine? It restarts for a few seconds. [y/N] " answer
    if [[ "$answer" == [yY] ]]; then
        db -c "alter system set listen_addresses = 'localhost'"
        systemctl restart postgresql
        systemctl restart flock-tracker
        echo "Done. To undo: sudo -u postgres psql -c 'alter system reset listen_addresses' && sudo systemctl restart postgresql"
    fi
fi
