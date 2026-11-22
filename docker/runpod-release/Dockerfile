FROM nvidia/cuda:12.8.1-cudnn-runtime-ubuntu22.04

# Pin the upstream portable archive and checksum together. Update both for a new release.
ARG RELEASE_VERSION=1.5.2
ARG RELEASE_SHA256=16a2955dbc429e56258ac6529fe028ae6aae8f4163000f6ee974aec9460285fa

RUN apt-get update \
    && apt-get install -y --no-install-recommends ca-certificates curl libgomp1 \
    && rm -rf /var/lib/apt/lists/*

WORKDIR /app
RUN set -eu; \
    archive="HOT-Step-CPP-v${RELEASE_VERSION}-linux-x64-cuda12.8.tar.gz"; \
    curl -fL --retry 5 --retry-delay 2 \
      "https://github.com/scragnog/HOT-Step-CPP/releases/download/v${RELEASE_VERSION}/${archive}" \
      -o "/tmp/${archive}"; \
    printf '%s  %s\n' "${RELEASE_SHA256}" "/tmp/${archive}" | sha256sum -c -; \
    tar -xzf "/tmp/${archive}" -C /app; \
    rm "/tmp/${archive}"; \
    test -x /app/runtime/bin/node; \
    test -x /app/engine/ace-server; \
    test -s /app/server/server.mjs; \
    test -s /app/server/data/model-registry.json; \
    test -s /app/profile-path.mjs; \
    test -s /app/ui/dist/index.html

COPY entrypoint.sh /usr/local/bin/hot-step-runpod
RUN chmod +x /usr/local/bin/hot-step-runpod

# Portable mode is required for the release bundle. The source-built `runpod`
# target leaves HOT_STEP_ROOT unset and uses a different entrypoint.
ENV HOT_STEP_ROOT=/app \
    HOT_STEP_DATA_ROOT=/workspace \
    HOT_STEP_PROFILE_DIR=/workspace/profile \
    ACESTEPCPP_EXE=/app/engine/ace-server \
    ACESTEPCPP_HOST=127.0.0.1 \
    ACESTEPCPP_PORT=8085 \
    SERVER_HOST=0.0.0.0 \
    SERVER_PORT=3001 \
    GGML_CUDA_GRAPH_OPT=1 \
    LD_LIBRARY_PATH=/app/engine:/usr/local/cuda/lib64

EXPOSE 3001
HEALTHCHECK --interval=30s --timeout=10s --start-period=120s --retries=3 \
    CMD curl -fsS "http://127.0.0.1:${SERVER_PORT}/api/health" >/dev/null || exit 1

ENTRYPOINT ["/usr/local/bin/hot-step-runpod"]
