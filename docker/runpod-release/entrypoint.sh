#!/bin/bash
# Start the portable HOT-Step release on a RunPod Pod.
# The source-built image uses docker/entrypoint.sh and must not set HOT_STEP_ROOT.
# This wrapper sets it, because the published archive is a portable release.
set -euo pipefail

# Fill proxy and legacy-library env for one data root. Echoes shell assignments
# so tests can capture them without starting the server.
prepare_runpod_env() {
    local data_root=$1
    local port=${SERVER_PORT:-3001}
    mkdir -p "$data_root" "${HOT_STEP_PROFILE_DIR:-$data_root/profile}" "$data_root/settings"

    # v1.3.6 volumes kept the SQLite library at <data>/data. v1.5 uses <data>/library.
    if [ -z "${DATA_DIR:-}" ] && [ -f "$data_root/data/hotstep.db" ] && [ ! -f "$data_root/library/hotstep.db" ]; then
        echo "export DATA_DIR=$(printf '%q' "$data_root/data")"
        echo "[HOT-Step] Using existing library at $data_root/data" >&2
    fi

    # The previous wrapper stored the writable env at <data>/config/.env.
    if [ ! -e "$data_root/settings/.env" ] && [ -f "$data_root/config/.env" ]; then
        cp "$data_root/config/.env" "$data_root/settings/.env"
        echo "[HOT-Step] Copied $data_root/config/.env to settings/.env" >&2
    fi

    # The proxy Host is <pod-id>-<port>.proxy.runpod.net. CORS_ORIGINS allows that
    # host and browser writes. A value already set in the template wins.
    if [ -z "${CORS_ORIGINS:-}" ] && [ -n "${RUNPOD_POD_ID:-}" ]; then
        echo "export CORS_ORIGINS=$(printf '%q' "https://${RUNPOD_POD_ID}-${port}.proxy.runpod.net")"
    fi
}

if [ "${BASH_SOURCE[0]}" != "$0" ]; then
    return 0
fi

DATA_ROOT=${HOT_STEP_DATA_ROOT:-/workspace}
case "$DATA_ROOT" in
    /*) ;;
    *) echo "HOT_STEP_DATA_ROOT must be an absolute path" >&2; exit 1 ;;
esac
export HOT_STEP_ROOT=${HOT_STEP_ROOT:-/app}
export HOT_STEP_DATA_ROOT=$DATA_ROOT
export HOT_STEP_PROFILE_DIR=${HOT_STEP_PROFILE_DIR:-$DATA_ROOT/profile}

eval "$(prepare_runpod_env "$DATA_ROOT")"

APP_ROOT=$HOT_STEP_ROOT
RESTART_MARKER="$("$APP_ROOT/runtime/bin/node" "$APP_ROOT/profile-path.mjs")"
[ -n "$RESTART_MARKER" ]

cd "$APP_ROOT/server"
while true; do
    "$APP_ROOT/runtime/bin/node" "$APP_ROOT/server/server.mjs" &
    child=$!
    trap 'kill -TERM "$child" 2>/dev/null || true; wait "$child" 2>/dev/null || true; exit 143' TERM INT
    status=0
    wait "$child" || status=$?
    trap - TERM INT
    if [ -f "$RESTART_MARKER" ]; then
        rm -f "$RESTART_MARKER"
        echo "[HOT-Step] Restarting..."
        continue
    fi
    exit "$status"
done
