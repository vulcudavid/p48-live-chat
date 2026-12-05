#!/usr/bin/env bash
set -euo pipefail

if [ $# -lt 1 ] || [ -z "${1:-}" ]; then
  echo "Usage: $0 <BASE_URL>" >&2
  exit 1
fi

BASE_URL="${1%/}"
FAILED=0

require_env() {
  local var_name="$1"
  if [ -z "${!var_name:-}" ]; then
    echo "ERROR: Missing required environment variable: $var_name" >&2
    exit 1
  fi
}

require_env "SEED_ADMIN_PASSWORD"
require_env "SEED_SUPERVISOR_PASSWORD"
require_env "SEED_AGENT_PASSWORD"
require_env "SEED_VISITOR_PASSWORD"

report() {
  local status="$1"
  local label="$2"
  local detail="${3:-}"
  if [ "$status" = "PASS" ]; then
    printf "PASS  %s%s\n" "$label" "${detail:+ ($detail)}"
  else
    printf "FAIL  %s%s\n" "$label" "${detail:+ ($detail)}"
    FAILED=1
  fi
}

# 1. GET /health -> 200 + db connected
health_tmp="$(mktemp)"
health_code="$(curl -sS -o "$health_tmp" -w "%{http_code}" "$BASE_URL/health" || echo "000")"
health_body="$(cat "$health_tmp" 2>/dev/null || true)"
rm -f "$health_tmp"
if [ "$health_code" = "200" ] && echo "$health_body" | grep -q '"db":"connected"'; then
  report "PASS" "GET /health" "HTTP 200, db=connected"
else
  report "FAIL" "GET /health" "HTTP $health_code, body=$health_body"
fi

# 2. GET /login -> 200
login_code="$(curl -sS -o /dev/null -w "%{http_code}" "$BASE_URL/login" || echo "000")"
if [ "$login_code" = "200" ]; then
  report "PASS" "GET /login" "HTTP 200"
else
  report "FAIL" "GET /login" "HTTP $login_code"
fi

# 3. GET /api/me without session -> 401
unauth_code="$(curl -sS -o /dev/null -w "%{http_code}" "$BASE_URL/api/me" || echo "000")"
if [ "$unauth_code" = "401" ]; then
  report "PASS" "GET /api/me (unauthenticated)" "HTTP 401"
else
  report "FAIL" "GET /api/me (unauthenticated)" "HTTP $unauth_code"
fi

# 4. Login + /api/me for each of the 4 seeded accounts
check_account() {
  local email="$1"
  local password="$2"
  local expected_role="$3"

  local cookie_jar
  cookie_jar="$(mktemp)"
  local login_body_file
  login_body_file="$(mktemp)"

  local login_status
  login_status="$(curl -sS -c "$cookie_jar" -o "$login_body_file" -w "%{http_code}" \
    -X POST "$BASE_URL/api/auth/login" \
    -H "Content-Type: application/json" \
    -d "{\"email\":\"$email\",\"password\":\"$password\"}" || echo "000")"

  if [ "$login_status" != "200" ]; then
    report "FAIL" "Login $email" "HTTP $login_status"
    rm -f "$cookie_jar" "$login_body_file"
    return
  fi

  local me_body_file
  me_body_file="$(mktemp)"
  local me_status
  me_status="$(curl -sS -b "$cookie_jar" -o "$me_body_file" -w "%{http_code}" "$BASE_URL/api/me" || echo "000")"
  local me_body
  me_body="$(cat "$me_body_file" 2>/dev/null || true)"

  if [ "$me_status" = "200" ] && echo "$me_body" | grep -q "\"role\":\"$expected_role\""; then
    report "PASS" "Auth $email ($expected_role)" "login=200, /api/me=200"
  else
    report "FAIL" "Auth $email ($expected_role)" "/api/me HTTP $me_status, body=$me_body"
  fi

  rm -f "$cookie_jar" "$login_body_file" "$me_body_file"
}

check_account "admin@p48.local" "$SEED_ADMIN_PASSWORD" "admin"
check_account "supervizor@p48.local" "$SEED_SUPERVISOR_PASSWORD" "supervizor"
check_account "agent@p48.local" "$SEED_AGENT_PASSWORD" "agent"
check_account "vizitator@p48.local" "$SEED_VISITOR_PASSWORD" "vizitator"

exit "$FAILED"
