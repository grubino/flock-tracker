#!/bin/bash
# Configure the tunnel. It asks for your ngrok domain and authtoken, and does NOT start it.
#
#   sudo scripts/setup-tunnel.sh
set -euo pipefail

REPO="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
ETC=/etc/flock-tracker
fail() { echo "ERROR: $*" >&2; exit 1; }

[[ $EUID -eq 0 ]] || fail "Run with sudo"
command -v ngrok > /dev/null || fail "Install ngrok first: https://ngrok.com/download/linux"
systemctl is-active --quiet flock-tracker || fail "Switch to the sandboxed server first (scripts/install-server.sh)"

read -rp "Your ngrok domain (like name.ngrok-free.app): " domain
domain="${domain#https://}"
domain="${domain%/}"
[[ "$domain" =~ ^[A-Za-z0-9.-]+$ ]] || fail "That does not look like a domain"
read -rsp "Your ngrok authtoken (it is not shown): " token
echo
[[ "$token" =~ ^[A-Za-z0-9_]+$ ]] || fail "That does not look like an authtoken"

# The key the app identifies itself with. Kept, so that installed apps go on working.
if [[ ! -s "$ETC/app-key" ]]; then
    (umask 077 && python3 -c 'import secrets; print(secrets.token_urlsafe(32))' > "$ETC/app-key")
fi
key="$(< "$ETC/app-key")"
port="$(sed -n 's/^TUNNEL_PORT=//p' "$ETC/flock-tracker.env")"

# Filled in by the shell itself, so the token never appears in the process list
config="$(< "$REPO/systemd/ngrok.yml.in")"
config="${config//@AUTHTOKEN@/$token}"
config="${config//@DOMAIN@/$domain}"
config="${config//@TUNNEL_PORT@/$port}"
config="${config//@APP_KEY@/$key}"
install -m 640 -o root -g flocktunnel /dev/null "$ETC/ngrok.yml"
printf '%s\n' "$config" > "$ETC/ngrok.yml"
ngrok config check --config "$ETC/ngrok.yml"

install -m 644 "$REPO/systemd/flock-tracker-ngrok.service" /etc/systemd/system/
systemctl daemon-reload

cat <<DONE

Configured, not started.

1. In frontend/.env.android.local put these two lines, then build and install the app:
     VITE_API_URL=https://$domain
     APP_KEY=$key
2. Open the tunnel:        sudo systemctl start flock-tracker-ngrok
3. Check it from outside:  scripts/check-tunnel.sh $domain
4. Only if all pass:       sudo systemctl enable flock-tracker-ngrok
Off switch, at any time:   sudo systemctl disable --now flock-tracker-ngrok
DONE
