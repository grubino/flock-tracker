#!/bin/bash
# Try the public address the way a stranger would, and the way the app does.
#
#   scripts/check-tunnel.sh name.ngrok-free.app
#
# Takes the app key from APP_KEY or frontend/.env.android.local, and asks if neither has it.
# Needs no sudo, and runs from any computer.
set -uo pipefail

domain="${1:?Usage: $0 name.ngrok-free.app}"
base="https://${domain#https://}"
key="${APP_KEY:-}"
env_file="$(dirname "${BASH_SOURCE[0]}")/../frontend/.env.android.local"
[[ -n "$key" || ! -f "$env_file" ]] || key="$(sed -n 's/^APP_KEY=//p' "$env_file" | tr -d '\r')"
[[ -n "$key" ]] || { read -rsp "App key: " key; echo; }
app="FlockTrackerAndroid/$key"
failed=0

status() { curl -s -o /dev/null -w '%{http_code}' --max-time 20 --path-as-is "$@"; }
expect() {   # expect "what" status curl-arguments...
    local what="$1" want="$2" got
    shift 2
    got="$(status "$@")"
    if [[ "$got" == "$want" ]]; then echo "  ok    $what"; else echo "  FAIL  $what (got $got, wanted $want)"; failed=1; fi
}

# A tunnel that is not running also answers 404, which would make every "refused" below look like
# a pass. So first make sure the app's own request gets through.
for attempt in 1 2 3 4 5; do
    reply="$(curl -s -D - -o /dev/null --max-time 20 -A "$app" "$base/api" | tr -d '\r')"
    got="$(awk 'NR==1 {print $2}' <<< "$reply")"
    [[ "$got" != 200 ]] || break
    [[ $attempt == 5 ]] || sleep 3
done
if [[ "$got" != 200 ]]; then
    reason="$(sed -n 's/^ngrok-error-code: //Ip' <<< "$reply")"
    case "$reason" in
        ERR_NGROK_3200) echo "The tunnel is offline. See: journalctl -u flock-tracker-ngrok -n 30" ;;
        "") echo "$base/api answered ${got:-nothing} with the app key, not 200. Either this key is not the one in the tunnel's policy, or the server is down." ;;
        *) echo "ngrok answered ${got} ($reason). See: https://ngrok.com/docs/errors/${reason,,}" ;;
    esac
    echo "Nothing was tested."
    exit 1
fi

echo "Without the app key: everything is refused"
for path in / /docs /api /api/animals /api/admin/users /api/auth/login; do
    expect "$path" 404 "$base$path"
done

echo "With the app key: the staff app's routes, still behind the login"
expect "the server answers" 200 -A "$app" "$base/api"
expect "animals need a login" 401 -A "$app" "$base/api/animals"
expect "locations need a login" 401 -A "$app" "$base/api/locations"
got="$(status -A "$app" "$base/api/agent/query/none")"
case "$got" in
    401) echo "  ok    questions need a login" ;;
    404) echo "  ok    questions are switched off" ;;
    *) echo "  FAIL  /api/agent/query/none (got $got, wanted 401, or 404 when switched off)"; failed=1 ;;
esac

echo "With the app key: everything else is refused"
for path in / /docs /openapi.json /download/apk /health /api/admin/users /api/agent/query-stream \
    /api/%61dmin/users /api/animals/../admin/users /api/animals/%2e%2e/admin/users \
    "/api/animals/..%2fadmin/users" /API/admin/users //api/admin/users /api/livestreams; do
    got="$(status -A "$app" "$base$path")"
    # 400 and 404 both mean refused; a redirect or a login prompt would mean it got through
    if [[ "$got" == 404 || "$got" == 400 ]]; then echo "  ok    $path"; else echo "  FAIL  $path (got $got)"; failed=1; fi
done
expect "registration" 404 -A "$app" -X POST "$base/api/auth/register"

echo "Wrong passwords get blocked (for a made-up account)"
login() {
    status -A "$app" -H 'Content-Type: application/json' \
        -d '{"email":"tunnel-check@example.com","password":"not-the-password"}' "$base/api/auth/login"
}
codes=""
for _ in 1 2 3 4 5 6 7; do codes+="$(login) "; done
# All 429 is right too, when this was already run in the last 15 minutes
if [[ "$codes" =~ ^((401|429)\ )+$ && "$codes" == *429* ]]; then echo "  ok    $codes"; else echo "  FAIL  $codes (wanted 401s, then 429)"; failed=1; fi

echo
if (( failed )); then echo "SOMETHING FAILED. Turn it off: sudo systemctl disable --now flock-tracker-ngrok"; exit 1; fi
echo "All checks passed."
