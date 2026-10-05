#!/bin/bash
set -euo pipefail

mkdir -p /workspace/models /workspace/adapters /workspace/data \
    /workspace/logs /workspace/config

# The release has empty models/adapters directories. Keep the portable paths
# usable while downloads and generated state live on the persistent volume.
for name in models adapters logs; do
    link="/app/${name}"
    target="/workspace/${name}"
    if [ -L "$link" ]; then
        [ "$(readlink "$link")" = "$target" ] || {
            echo "Unexpected symlink at $link" >&2
            exit 1
        }
        continue
    fi
    if [ -d "$link" ]; then
        rmdir "$link" || {
            echo "Expected an empty release directory at $link" >&2
            exit 1
        }
    fi
    ln -s "$target" "$link"
done

# Keep the packaged server/data files in place. The portable server reads its
# model registry and assistant knowledge there; DATA_DIR redirects user data.
if [ ! -e /workspace/config/.env ]; then
    cp /app/.env.example /workspace/config/.env
fi
# Settings hot-reload reads this file rather than the process environment.
# Keep its data path on the volume even after a settings edit.
sed -i 's#^DATA_DIR=[.]/server/data$#DATA_DIR=/workspace/data#' /workspace/config/.env
if ! grep -Eq '^[[:space:]]*DATA_DIR=' /workspace/config/.env; then
    printf '\nDATA_DIR=/workspace/data\n' >> /workspace/config/.env
fi
if [ ! -L /app/.env ]; then
    [ ! -e /app/.env ] || { echo "Unexpected /app/.env" >&2; exit 1; }
    ln -s /workspace/config/.env /app/.env
fi

cd /app/server
while true; do
    /app/runtime/bin/node /app/server/server.mjs &
    child=$!
    trap 'kill -TERM "$child" 2>/dev/null || true' TERM INT
    status=0
    wait "$child" || status=$?
    trap - TERM INT
    if [ -f /app/.restart-requested ]; then
        rm /app/.restart-requested
        continue
    fi
    exit "$status"
done
