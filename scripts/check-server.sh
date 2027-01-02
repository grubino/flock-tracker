#!/bin/bash
# After switching over: prove the sandbox holds and the access rules answer as they should.
#
#   sudo scripts/check-server.sh
set -uo pipefail

[[ $EUID -eq 0 ]] || { echo "Run with sudo" >&2; exit 1; }
pid="$(systemctl show -p MainPID --value flock-tracker)"
[[ "$pid" != 0 ]] || { echo "flock-tracker is not running" >&2; exit 1; }
lan="$(hostname -I | awk '{print $1}')"
failed=0

check() {   # check "what should be true" command...
    local what="$1"
    shift
    if "$@" &> /dev/null; then echo "  ok    $what"; else echo "  FAIL  $what"; failed=1; fi
}
not() { ! "$@"; }
# Run as an account, inside the server's view of the filesystem
inside() { nsenter --target "$pid" --mount -- runuser -u flocktracker -- "$@"; }
connect() { timeout 5 runuser -u "$1" -- bash -c "exec 3<> /dev/tcp/$2/$3"; }
# A refusal proves something only if the port is open to everyone else
blocked() {   # blocked account host port
    if timeout 5 bash -c "exec 3<> /dev/tcp/$2/$3" 2> /dev/null; then
        check "$1 cannot connect to $2:$3" not connect "$1" "$2" "$3"
    else
        echo "  --    nothing listens on $2:$3, so nothing to check"
    fi
}
answers() {   # answers expected-status curl-arguments...
    local want="$1" got
    shift
    got="$(curl -ks -o /dev/null -w '%{http_code}' --max-time 10 "$@")"
    [[ "$got" == "$want" ]]
}

echo "Account and files"
check "the server runs as flocktracker" test "$(ps -o user:32= -p "$pid" | tr -d ' ')" = flocktracker
check "it cannot list home directories" not inside ls "/home/${SUDO_USER:-root}"
check "it cannot use Docker" not inside test -w /run/docker.sock
check "it cannot change its own code" not inside test -w /opt/flock-tracker/backend/app
check "it cannot change its own settings" not inside test -w /etc/flock-tracker/flock-tracker.env
check "it can save uploads" inside test -w /var/lib/flock-tracker/uploads
check "the tunnel account cannot read the settings" not runuser -u flocktunnel -- test -r /etc/flock-tracker/flock-tracker.env

echo "Network"
check "the firewall rules are loaded" nft list table inet flock_tracker
check "the server reaches PostgreSQL" connect flocktracker 127.0.0.1 5432
check "the server reaches Redis" connect flocktracker 127.0.0.1 6379
for port in 22 4000 5433 8000 8001 8080 8085 18789; do
    blocked flocktracker 127.0.0.1 "$port"
done
blocked flocktracker "$lan" 8080
blocked flocktracker 1.1.1.1 443
check "the tunnel account reaches the tunnel port" connect flocktunnel 127.0.0.1 8443
check "the tunnel account reaches ngrok" connect flocktunnel connect.ngrok-agent.com 443
check "the tunnel account reaches ngrok's revocation list" connect flocktunnel crl.ngrok-agent.com 80
for port in 443 5432 6379 4000 8000 8080 18789; do
    blocked flocktunnel 127.0.0.1 "$port"
done
blocked flocktunnel "$lan" 443

echo "Answers on the LAN"
check "the server is healthy" answers 200 https://localhost/health
check "animals need a login" answers 401 https://localhost/api/animals
check "locations need a login" answers 401 https://localhost/api/locations
check "API docs are off" answers 404 https://localhost/docs
echo "Answers on the tunnel port"
check "animals need a login" answers 401 https://localhost:8443/api/animals
check "admin is not there" answers 404 https://localhost:8443/api/admin/users
check "registration is not there" answers 404 -X POST https://localhost:8443/api/auth/register
check "web pages are not there" answers 404 https://localhost:8443/

# Features that are on with no worker to do them would only fail in the app
wants_ai() { grep -qiE '^(RECEIPT_UPLOADS_ENABLED|AGENT_ENABLED)=(true|1|yes|on)' /etc/flock-tracker/flock-tracker.env; }
if [[ ! -f /etc/systemd/system/flock-tracker-ai.service ]]; then
    echo "AI worker"
    if wants_ai; then
        check "set up, as the server has AI features switched on (sudo scripts/setup-ai.sh)" false
    else
        echo "  --    not set up, and the server has the AI features off"
    fi
else
    echo "AI worker"
    ai_pid="$(systemctl show -p MainPID --value flock-tracker-ai)"
    query_url="$(sed -n 's/^AI_QUERY_DATABASE_URL=//p' /etc/flock-tracker/ai.env)"
    # Run SQL as the role that model-written queries use. The password stays out of the arguments.
    asks() {
        URL="$query_url" /opt/flock-tracker/venv/bin/python -c \
            'import os, sys, psycopg2; psycopg2.connect(os.environ["URL"]).cursor().execute(sys.argv[1])' "$1"
    }
    check "the worker is running" test "$ai_pid" != 0
    check "it runs as flockai" test "$(ps -o user:32= -p "$ai_pid" | tr -d ' ')" = flockai
    check "its firewall rules are loaded" nft list table inet flock_tracker_ai
    check "it reaches PostgreSQL" connect flockai 127.0.0.1 5432
    check "it reaches Redis" connect flockai 127.0.0.1 6379
    check "it reaches OpenRouter" connect flockai openrouter.ai 443
    for port in 22 443 4000 5433 8000 8001 8080 8085 8443 18789; do
        blocked flockai 127.0.0.1 "$port"
    done
    blocked flockai "$lan" 443
    gateway="$(ip route show default | awk '{print $3; exit}')"
    [[ -z "$gateway" ]] || blocked flockai "$gateway" 80
    check "it cannot read the server's settings" not runuser -u flockai -- test -r /etc/flock-tracker/flock-tracker.env
    check "the server cannot read the OpenRouter key" not runuser -u flocktracker -- test -r /etc/flock-tracker/ai.env
    check "the tunnel account cannot either" not runuser -u flocktunnel -- test -r /etc/flock-tracker/ai.env
    check "questions can read animals" asks "select count(*) from animals"
    check "questions cannot read user accounts" not asks "select count(*) from users"
    check "questions cannot read cameras" not asks "select count(*) from livestreams"
    check "questions cannot change anything" not asks "set transaction read write; delete from animals where false"
fi

if [[ -f /etc/systemd/system/flock-tracker-wave.service ]]; then
    echo "Wave worker"
    wave_pid="$(systemctl show -p MainPID --value flock-tracker-wave)"
    wave_url="$(sed -n 's/^DATABASE_URL=//p' /etc/flock-tracker/wave.env)"
    # Run SQL as the worker's role. The password stays out of the arguments.
    may() {
        URL="$wave_url" /opt/flock-tracker/venv/bin/python -c \
            'import os, sys, psycopg2; psycopg2.connect(os.environ["URL"]).cursor().execute(sys.argv[1])' "$1"
    }
    check "the worker is running" test "$wave_pid" != 0
    check "it runs as flockwave" test "$(ps -o user:32= -p "$wave_pid" | tr -d ' ')" = flockwave
    check "its firewall rules are loaded" nft list table inet flock_tracker_wave
    check "it reaches PostgreSQL" connect flockwave 127.0.0.1 5432
    check "it reaches Wave" connect flockwave gql.waveapps.com 443
    for port in 22 443 4000 5433 6379 8000 8001 8080 8085 8443 18789; do
        blocked flockwave 127.0.0.1 "$port"
    done
    blocked flockwave "$lan" 443
    gateway="$(ip route show default | awk '{print $3; exit}')"
    [[ -z "$gateway" ]] || blocked flockwave "$gateway" 80
    check "it cannot read the server's settings" not runuser -u flockwave -- test -r /etc/flock-tracker/flock-tracker.env
    check "the server cannot read the Wave token" not runuser -u flocktracker -- test -r /etc/flock-tracker/wave.env
    check "the tunnel account cannot either" not runuser -u flocktunnel -- test -r /etc/flock-tracker/wave.env
    ! id flockai &> /dev/null ||
        check "the AI worker cannot either" not runuser -u flockai -- test -r /etc/flock-tracker/wave.env
    check "it can read what is queued" may "select count(*) from wave_records"
    check "it cannot read expenses" not may "select count(*) from expenses"
    check "it cannot read user accounts" not may "select count(*) from users"
    check "it cannot change what is queued" not may "update wave_records set payload = payload where false"
elif grep -qiE '^WAVE_ENABLED=(true|1|yes|on)' /etc/flock-tracker/flock-tracker.env; then
    echo "Wave worker"
    check "set up, as the server has the Wave page switched on (sudo scripts/setup-wave.sh)" false
fi

echo
systemd-analyze security flock-tracker.service --no-pager | tail -n 1
if (( failed )); then echo "SOMETHING FAILED. Keep the tunnel off."; exit 1; fi
echo "All checks passed."
