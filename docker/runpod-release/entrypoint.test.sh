#!/bin/bash
# Checks the portable RunPod entrypoint's volume decisions without starting Node.
set -euo pipefail
here=$(cd "$(dirname "$0")" && pwd)
# shellcheck disable=SC1091
source "$here/entrypoint.sh"

fail() { echo "FAIL: $*" >&2; exit 1; }
unset HOT_STEP_PROFILE_DIR HOT_STEP_DATA_ROOT HOT_STEP_ROOT || true

tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT

# New volume: no legacy library, no proxy id, no exports.
out=$(DATA_DIR= SERVER_PORT=3001 RUNPOD_POD_ID= CORS_ORIGINS= prepare_runpod_env "$tmp/fresh" 2>"$tmp/fresh.err")
[ -z "$out" ] || fail "fresh volume exported: $out"
[ -d "$tmp/fresh/settings" ] || fail "settings dir missing"

# Legacy v1.3.6 library stays put when the v1.5 library is absent.
mkdir -p "$tmp/old/data" "$tmp/old/config"
touch "$tmp/old/data/hotstep.db"
printf 'DATA_DIR=/workspace/data\n' > "$tmp/old/config/.env"
out=$(DATA_DIR= SERVER_PORT=3001 RUNPOD_POD_ID= CORS_ORIGINS= prepare_runpod_env "$tmp/old" 2>"$tmp/old.err")
printf '%s\n' "$out" | grep -q "export DATA_DIR=$tmp/old/data" || fail "legacy DATA_DIR: $out"
[ -f "$tmp/old/settings/.env" ] || fail "old .env was not copied"
grep -q 'Using existing library' "$tmp/old.err" || fail "legacy log missing"

# An existing v1.5 library wins over a leftover v1.3.6 database.
mkdir -p "$tmp/both/data" "$tmp/both/library"
touch "$tmp/both/data/hotstep.db" "$tmp/both/library/hotstep.db"
out=$(DATA_DIR= SERVER_PORT=3001 RUNPOD_POD_ID= CORS_ORIGINS= prepare_runpod_env "$tmp/both")
printf '%s\n' "$out" | grep -q DATA_DIR && fail "both libraries should keep the default: $out"

# RunPod injects the pod id. The proxy origin follows SERVER_PORT.
out=$(DATA_DIR= SERVER_PORT=3001 RUNPOD_POD_ID=pod123 CORS_ORIGINS= prepare_runpod_env "$tmp/proxy")
printf '%s\n' "$out" | grep -q 'export CORS_ORIGINS=https://pod123-3001.proxy.runpod.net' || fail "cors: $out"
out=$(DATA_DIR= SERVER_PORT=3001 RUNPOD_POD_ID=pod123 CORS_ORIGINS=https://already.example prepare_runpod_env "$tmp/proxy2")
printf '%s\n' "$out" | grep -q CORS_ORIGINS && fail "preset CORS was replaced: $out"

echo "ok"
