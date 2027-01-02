#!/bin/bash
# Set up the Wave worker: its account, database role, settings, network limits and service.
# Safe to run again. It does not turn the Wave page on.
#
#   sudo scripts/migrate.sh     # first: adds the tables
#   sudo scripts/deploy.sh      # then: the worker runs from /opt/flock-tracker
#   sudo scripts/setup-wave.sh
set -Eeuo pipefail
# Never stop without saying so
trap 'echo "ERROR: setup stopped at line $LINENO" >&2' ERR
umask 022

REPO="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
ETC=/etc/flock-tracker
APP=/opt/flock-tracker
ENV="$ETC/wave.env"
fail() { echo "ERROR: $*" >&2; exit 1; }
# The last value of a name in a settings file, or nothing. There is no wave.env the first time.
value() { [[ ! -f "$2" ]] || sed -n "s/^$1=//p" "$2" | tail -n 1; }
random() { python3 -c 'import secrets; print(secrets.token_urlsafe(32))'; }

[[ $EUID -eq 0 ]] || fail "Run with sudo"
for command in nft psql python3; do
    command -v "$command" > /dev/null || fail "$command is not installed"
done
[[ -f "$ETC/flock-tracker.env" ]] || fail "Set up the server first (scripts/install-server.sh)"
[[ -f "$APP/backend/app/wave/worker.py" && -x "$APP/venv/bin/python" ]] ||
    fail "Deploy this code first: sudo $REPO/scripts/deploy.sh"

url="$(value DATABASE_URL "$ETC/flock-tracker.env")"
database="${url##*/}"
database="${database%%\?*}"
[[ "$database" =~ ^[A-Za-z0-9_-]+$ ]] || fail "Cannot read the database name from DATABASE_URL"
[[ "$url" =~ @(localhost|127\.0\.0\.1)(:5432)?/ ]] ||
    fail "The worker can only reach PostgreSQL on this machine, port 5432"
column="$(sudo -u postgres psql -X -tA -d "$database" -c "SELECT 1 FROM information_schema.columns
    WHERE table_name = 'expenses' AND column_name = 'payment_account_id'")"
[[ "$column" == 1 ]] || fail "The database has not been migrated: sudo $REPO/scripts/migrate.sh"

# --- The token, not shown and never on a command line
token="$(value WAVE_TOKEN "$ENV")"
echo "The token has the full rights of your Wave login. Create one just for this server."
read -rsp "Wave full access token${token:+ (Enter keeps the current one)}: " entered
echo
entered="${entered//[[:space:]]/}"
token="${entered:-$token}"
[[ "$token" =~ ^[A-Za-z0-9._~+/=-]{16,}$ ]] || fail "That does not look like a token. Nothing was changed."

# --- The business, chosen from what the token can see
listing="$(cd "$APP/backend" && printf '%s\n' "$token" |
    PYTHONDONTWRITEBYTECODE=1 "$APP/venv/bin/python" -m app.wave.client)" ||
    fail "Wave did not accept that. Nothing was changed."
mapfile -t businesses <<< "$listing"
[[ -n "$listing" ]] || fail "This token sees no business"
current="$(value WAVE_BUSINESS_ID "$ENV")"
keep=""
echo "Businesses:"
for i in "${!businesses[@]}"; do
    IFS=$'\t' read -r id classic name <<< "${businesses[$i]}"
    note=""
    [[ "$classic" != classic ]] || note="  (classic accounting: cannot be used)"
    [[ "$id" != "$current" ]] || { note="$note  (current)"; keep=$((i + 1)); }
    printf '  %2d. %s%s\n' $((i + 1)) "$name" "$note"
done
read -rp "Which one are the farm's books?${keep:+ [$keep]} " choice
choice="${choice:-$keep}"
[[ "$choice" =~ ^[0-9]+$ ]] && (( choice >= 1 && choice <= ${#businesses[@]} )) ||
    fail "No business chosen. Nothing was changed."
IFS=$'\t' read -r business classic name <<< "${businesses[choice - 1]}"
[[ "$classic" != classic ]] || fail "Wave cannot add expenses to a business on classic accounting"

# --- An account that cannot log in or use sudo
id flockwave &> /dev/null ||
    useradd --system --user-group --no-create-home --home-dir /nonexistent --shell /usr/sbin/nologin flockwave

# --- Database role. The password is kept from last time if there is one.
password="$([[ ! -f "$ENV" ]] || sed -n "s#^DATABASE_URL=postgresql://[a-z_]*:\([^@]*\)@.*#\1#p" "$ENV" | tail -n 1)"
password="${password:-$(random)}"
# Passed on standard input: a command line can be read by anyone on the machine
{
    printf "\\\\set wave_password '%s'\n" "$password"
    cat "$REPO/systemd/wave-db-role.sql"
} | sudo -u postgres psql -X -q -v ON_ERROR_STOP=1 -d "$database" > /dev/null

# --- Settings
secret="$(value SECRET_KEY "$ENV")"
install -m 640 -o root -g flockwave /dev/null "$ENV"
cat > "$ENV" <<SETTINGS
# Settings for flock-tracker-wave.service. After a change: sudo systemctl restart flock-tracker-wave
WAVE_TOKEN=$token
WAVE_BUSINESS_ID=$business
DATABASE_URL=postgresql://flock_wave:$password@127.0.0.1:5432/$database
# Not the server's key: this one signs nothing. The code the two share insists on having one.
SECRET_KEY=${secret:-$(random)}
SETTINGS

# --- Network limits, then the service
install -m 644 "$REPO/systemd/flock-tracker-wave.nft" "$ETC/firewall-wave.nft"
nft -c -f "$ETC/firewall-wave.nft" || fail "$ETC/firewall-wave.nft has an error"
install -m 644 "$REPO/systemd/flock-tracker-wave.service" "$REPO/systemd/flock-tracker-wave-firewall.service" \
    /etc/systemd/system/
systemctl daemon-reload
systemctl enable --now flock-tracker-wave-firewall
systemctl reload flock-tracker-wave-firewall   # if it was already on, load the file as it is now
systemctl enable flock-tracker-wave
systemctl restart flock-tracker-wave

sleep 5
if ! systemctl is-active --quiet flock-tracker-wave; then
    journalctl -u flock-tracker-wave -n 40 --no-pager
    fail "The worker did not stay up. Turn it off with: systemctl disable --now flock-tracker-wave"
fi

cat <<DONE

The Wave worker is running, sending to "$name". Nothing is sent until someone presses Send.

1. Check it:   sudo $REPO/scripts/check-server.sh
2. Only if all pass, add to $ETC/flock-tracker.env:
       WAVE_ENABLED=true
       WAVE_START_DATE=YYYY-MM-DD      # older expenses are never listed
   then:       sudo systemctl restart flock-tracker
3. Build the web app with VITE_WAVE_ENABLED=true and deploy it. Set up accounts on its Wave page.
Off switch:    sudo systemctl disable --now flock-tracker-wave
DONE
