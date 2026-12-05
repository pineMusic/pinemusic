#!/usr/bin/env bash
# One-time setup: creates the master login, allowlists it, and verifies sign-in.
# The password is read with hidden input and never printed or stored.
set -euo pipefail
cd "$(dirname "$0")"

REF=bndjtljsdpyvouencdyz
PROJECT_URL="https://$REF.supabase.co"
TOKEN="$(cat .supabase-token)"

read -rp "Email for the master login: " EMAIL
EMAIL="${EMAIL//[[:space:]]/}"
read -rsp "Choose a password (8+ characters, not shown): " PASS1; echo
read -rsp "Repeat the password: " PASS2; echo

[[ "$EMAIL" == *@*.* ]] || { echo "That doesn't look like an email address."; exit 1; }
[[ "$PASS1" == "$PASS2" ]] || { echo "The passwords don't match."; exit 1; }
(( ${#PASS1} >= 8 )) || { echo "Use at least 8 characters."; exit 1; }

SERVICE_ROLE="$(curl -sS -H "Authorization: Bearer $TOKEN" \
  "https://api.supabase.com/v1/projects/$REF/api-keys?reveal=true" \
  | python3 -c 'import json,sys; print(next(k["api_key"] for k in json.load(sys.stdin) if k.get("name") == "service_role"))')"

umask 077
python3 - "$EMAIL" "$PASS1" > /tmp/pinemusic-user.json <<'PY'
import json, sys
print(json.dumps({"email": sys.argv[1], "password": sys.argv[2], "email_confirm": True}))
PY

STATUS="$(curl -sS -o /tmp/pinemusic-user-out.json -w '%{http_code}' -X POST "$PROJECT_URL/auth/v1/admin/users" \
  -H "apikey: $SERVICE_ROLE" -H "Authorization: Bearer $SERVICE_ROLE" \
  -H "Content-Type: application/json" --data @/tmp/pinemusic-user.json)"

if [[ "$STATUS" == "200" || "$STATUS" == "201" ]]; then
  echo "Created login for $EMAIL."
else
  echo "Create returned HTTP $STATUS; updating the existing user instead."
  USER_ID="$(curl -sS "$PROJECT_URL/auth/v1/admin/users?per_page=200" \
    -H "apikey: $SERVICE_ROLE" -H "Authorization: Bearer $SERVICE_ROLE" \
    | WANT="$EMAIL" python3 -c '
import json, os, sys
want = os.environ["WANT"].lower()
data = json.load(sys.stdin)
users = data.get("users", data if isinstance(data, list) else [])
print(next((u["id"] for u in users if (u.get("email") or "").lower() == want), ""))
')"
  if [[ -z "${USER_ID:-}" ]]; then
    echo "Could not find or create that user. Response:"
    cat /tmp/pinemusic-user-out.json
    exit 1
  fi
  curl -sS -o /tmp/pinemusic-user-out.json -w 'Password update HTTP %{http_code}\n' \
    -X PUT "$PROJECT_URL/auth/v1/admin/users/$USER_ID" \
    -H "apikey: $SERVICE_ROLE" -H "Authorization: Bearer $SERVICE_ROLE" \
    -H "Content-Type: application/json" --data @/tmp/pinemusic-user.json
fi

# Allow this email to publish.
python3 - "$EMAIL" > /tmp/pinemusic-allowlist.json <<'PY'
import json, sys
email = sys.argv[1].replace("'", "''")
print(json.dumps({"query": "insert into public.admin_emails (email) values ('%s') on conflict (email) do nothing;" % email}))
PY
curl -sS -o /dev/null -w 'Allowlist HTTP %{http_code}\n' -X POST "https://api.supabase.com/v1/projects/$REF/database/query" \
  -H "Authorization: Bearer $TOKEN" -H "Content-Type: application/json" --data @/tmp/pinemusic-allowlist.json

# Confirm the password actually signs in.
curl -sS -H "Authorization: Bearer $TOKEN" \
  "https://api.supabase.com/v1/projects/$REF/api-keys?reveal=true" > /tmp/pinemusic-keys.json
python3 - "$PROJECT_URL" "$EMAIL" "$PASS1" <<'PY'
import json, sys, urllib.error, urllib.parse, urllib.request
url, email, password = sys.argv[1:4]
anon = next(k["api_key"] for k in json.load(open("/tmp/pinemusic-keys.json")) if k.get("name") == "anon")
body = json.dumps({"email": email, "password": password}).encode()
req = urllib.request.Request(url + "/auth/v1/token?grant_type=password", data=body,
    headers={"apikey": anon, "Content-Type": "application/json"})
try:
    res = json.load(urllib.request.urlopen(req))
    print("Sign-in test: OK" if res.get("access_token") else "Sign-in test: unexpected response")
except urllib.error.HTTPError as exc:
    print("Sign-in test FAILED: HTTP", exc.code, exc.read().decode("utf-8", "replace")[:300])
except Exception as exc:
    print("Sign-in test FAILED:", exc)
PY

rm -f /tmp/pinemusic-user.json /tmp/pinemusic-user-out.json /tmp/pinemusic-keys.json
echo "Done. Next: open http://127.0.0.1:4178/master-login123/ and add your authenticator."
