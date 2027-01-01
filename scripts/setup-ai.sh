#!/bin/bash
# Set up the AI worker: its account, database roles, settings, network limits and service.
# Safe to run again. It does not turn receipt reading or questions on in the server or the app.
#
#   sudo scripts/deploy.sh      # first: the worker runs from /opt/flock-tracker
#   sudo scripts/setup-ai.sh
set -Eeuo pipefail
# Never stop without saying so
trap 'echo "ERROR: setup stopped at line $LINENO" >&2' ERR
umask 022

REPO="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
ETC=/etc/flock-tracker
APP=/opt/flock-tracker
ENV="$ETC/ai.env"
fail() { echo "ERROR: $*" >&2; exit 1; }
# The last value of a name in a settings file, or nothing. There is no ai.env the first time.
value() { [[ ! -f "$2" ]] || sed -n "s/^$1=//p" "$2" | tail -n 1; }
random() { python3 -c 'import secrets; print(secrets.token_urlsafe(32))'; }

[[ $EUID -eq 0 ]] || fail "Run with sudo"
for command in nft psql python3; do
    command -v "$command" > /dev/null || fail "$command is not installed"
done
[[ -f "$ETC/flock-tracker.env" ]] || fail "Set up the server first (scripts/install-server.sh)"
[[ -f "$APP/backend/app/ai/worker.py" && -x "$APP/venv/bin/celery" ]] ||
    fail "Deploy this code first: sudo $REPO/scripts/deploy.sh"

url="$(value DATABASE_URL "$ETC/flock-tracker.env")"
database="${url##*/}"
database="${database%%\?*}"
[[ "$database" =~ ^[A-Za-z0-9_-]+$ ]] || fail "Cannot read the database name from DATABASE_URL"
[[ "$url" =~ @(localhost|127\.0\.0\.1)(:5432)?/ ]] ||
    fail "The worker can only reach PostgreSQL on this machine, port 5432"

# --- The key, not shown and never on a command line
key="$(value OPENROUTER_API_KEY "$ENV")"
read -rsp "OpenRouter key${key:+ (Enter keeps the current one)}: " entered
echo
# A whole line copied from a settings file will do too
entered="$(sed -E 's/^[[:space:]]*(export[[:space:]]+)?(OPENROUTER_API_KEY=)?//; s/["'\''[:space:]]//g' <<< "$entered")"
key="${entered:-$key}"
[[ "$key" =~ ^[A-Za-z0-9_-]{20,}$ ]] ||
    fail "That does not look like an OpenRouter key (it starts sk-or-). Nothing was changed."

# --- An account that cannot log in or use sudo
id flockai &> /dev/null ||
    useradd --system --user-group --no-create-home --home-dir /nonexistent --shell /usr/sbin/nologin flockai

# --- Database roles. Passwords are kept from last time if there are any.
password_in() { [[ ! -f "$ENV" ]] || sed -n "s#^$1=postgresql://[a-z_]*:\([^@]*\)@.*#\1#p" "$ENV" | tail -n 1; }
ai_password="$(password_in DATABASE_URL)"
query_password="$(password_in AI_QUERY_DATABASE_URL)"
ai_password="${ai_password:-$(random)}"
query_password="${query_password:-$(random)}"
# Passed on standard input: a command line can be read by anyone on the machine
{
    printf "\\\\set ai_password '%s'\n" "$ai_password"
    printf "\\\\set query_password '%s'\n" "$query_password"
    cat "$REPO/systemd/ai-db-roles.sql"
} | sudo -u postgres psql -X -q -v ON_ERROR_STOP=1 -d "$database" > /dev/null

# --- Settings
model="$(value AI_MODEL "$ENV")"
secret="$(value SECRET_KEY "$ENV")"
install -m 640 -o root -g flockai /dev/null "$ENV"
cat > "$ENV" <<SETTINGS
# Settings for flock-tracker-ai.service. After a change: sudo systemctl restart flock-tracker-ai
OPENROUTER_API_KEY=$key
${model:+AI_MODEL=$model}
DATABASE_URL=postgresql://flock_ai:$ai_password@127.0.0.1:5432/$database
AI_QUERY_DATABASE_URL=postgresql://flock_ai_ro:$query_password@127.0.0.1:5432/$database
REDIS_URL=redis://127.0.0.1:6379/0
# Not the server's key: this one signs nothing. The code the two share insists on having one.
SECRET_KEY=${secret:-$(random)}
SETTINGS

# --- Network limits, then the service
install -m 644 "$REPO/systemd/flock-tracker-ai.nft" "$ETC/firewall-ai.nft"
nft -c -f "$ETC/firewall-ai.nft" || fail "$ETC/firewall-ai.nft has an error"
install -m 644 "$REPO/systemd/flock-tracker-ai.service" "$REPO/systemd/flock-tracker-ai-firewall.service" \
    /etc/systemd/system/
systemctl daemon-reload
systemctl enable --now flock-tracker-ai-firewall
systemctl reload flock-tracker-ai-firewall   # if it was already on, load the file as it is now
systemctl enable flock-tracker-ai
systemctl restart flock-tracker-ai

sleep 5
if ! systemctl is-active --quiet flock-tracker-ai; then
    journalctl -u flock-tracker-ai -n 40 --no-pager
    fail "The worker did not stay up. Turn it off with: systemctl disable --now flock-tracker-ai"
fi

cat <<DONE

The AI worker is running. The app does not offer its features yet.

1. Check it:   sudo $REPO/scripts/check-server.sh
2. Only if all pass, add to $ETC/flock-tracker.env:
       RECEIPT_UPLOADS_ENABLED=true
       AGENT_ENABLED=true
   then:       sudo systemctl restart flock-tracker
3. Build the web and Android apps with VITE_RECEIPT_UPLOADS_ENABLED=true and VITE_AGENT_ENABLED=true.
Off switch:    sudo systemctl disable --now flock-tracker-ai
DONE
