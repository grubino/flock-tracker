#!/bin/bash
# Try the public address the way a stranger would, and the way the app does.
#
#   scripts/check-tunnel.sh name.ngrok-free.app
#
# Asks for the app key (or set APP_KEY). Needs no sudo, and runs from any computer.
set -uo pipefail

domain="${1:?Usage: $0 name.ngrok-free.app}"
base="https://${domain#https://}"
key="${APP_KEY:-}"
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

echo "Without the app key: everything is refused"
for path in / /docs /api /api/animals /api/admin/users /api/auth/login; do
    expect "$path" 404 "$base$path"
done

echo "With the app key: the staff app's routes, still behind the login"
expect "the server answers" 200 -A "$app" "$base/api"
expect "animals need a login" 401 -A "$app" "$base/api/animals"
expect "locations need a login" 401 -A "$app" "$base/api/locations"

echo "With the app key: everything else is refused"
for path in / /docs /openapi.json /download/apk /health /api/admin/users /api/agent/query \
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
if [[ "$codes" == 401* && "$codes" == *429* ]]; then echo "  ok    $codes"; else echo "  FAIL  $codes (wanted 401s, then 429)"; failed=1; fi

echo
if (( failed )); then echo "SOMETHING FAILED. Turn it off: sudo systemctl disable --now flock-tracker-ngrok"; exit 1; fi
echo "All checks passed."
