#!/usr/bin/env bash
# Saves a Supabase personal access token to .supabase-token (hidden input).
set -euo pipefail
cd "$(dirname "$0")"

printf 'Paste your Supabase token (starts with sbp_, it will not be shown), then press Enter: '
read -rsp '' token
printf '\n'

token="${token//[[:space:]]/}"
if [[ -z "$token" ]]; then
  echo "No token entered."
  exit 1
fi

umask 077
printf '%s' "$token" > .supabase-token
echo "Saved. You can close this panel."
