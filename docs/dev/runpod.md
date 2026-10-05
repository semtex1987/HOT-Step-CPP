# RunPod Pod template

HOT-Step runs on a RunPod GPU Pod as one container: the Node server serves the UI on port 3001 and starts the C++ engine internally on port 8085. This is a Pod template, not a RunPod Serverless worker. The image contains code, binaries, and built-in Lua plugins. Model weights, generated audio, the SQLite database, adapters, and logs live on the Pod's `/workspace` volume.

## Wrap the upstream portable release

The [release image workflow](../../.github/workflows/runpod-release-image.yml) downloads the published [v1.3.6 Linux CUDA 12.8 archive](https://github.com/scragnog/HOT-Step-CPP/releases/tag/v1.3.6), verifies its SHA256, and packages it over a matching CUDA runtime image. The archive already contains Node, the C++ binaries and shared libraries, the server bundle, UI, plugins, and static data. This image does not compile source or install npm packages. It tracks the pinned upstream release, so changes on this fork's `master` are not included until upstream publishes them in a new release.

The workflow publishes `ghcr.io/semtex1987/hot-step-cpp:runpod-release-v1.3.6-cuda12.8` and an image tag tied to the wrapper commit. It runs when its Dockerfile or workflow changes and can be started manually from Actions. To use a newer upstream release, update the version, SHA256 and image tag together. The checksum is listed beside the archive on the upstream release page.

The archive's `server/data` stays inside the image because the portable server reads its model registry and assistant knowledge there. Models, adapters, the SQLite database, generated audio, logs, and the writable `.env` file live under `/workspace`. The wrapper starts the bundled Node runtime directly, without trying to open a desktop browser. Use the release image tag in the RunPod template settings below if you want this path.

## Build current source in GitHub Actions

The [RunPod image workflow](../../.github/workflows/runpod-image.yml) builds and publishes a Linux x86_64 image to GitHub Container Registry when Docker, engine, server, UI, or plugin files change on `master`. It also supports a manual run from the Actions tab. The workflow initializes the required submodules and uses the same RunPod build arguments shown below. No registry password is needed; GitHub's `GITHUB_TOKEN` publishes to GHCR with `packages: write` permission.

Each run publishes `ghcr.io/semtex1987/hot-step-cpp:sha-<full-commit-sha>`. Runs on `master` also update `ghcr.io/semtex1987/hot-step-cpp:master`. Use the SHA tag for a fixed template version, or the `master` tag if you want the template to use the newest published image when you deploy a new Pod. Make the GHCR package public before using it in RunPod without registry credentials; a private package needs a RunPod registry authentication entry.

## Build the image locally

Build from a recursive clone on an x86_64 Linux Docker host. On Apple Silicon, use `docker buildx build --platform linux/amd64` with an x86_64 builder; CUDA cross-compilation under emulation is very slow. The `engine/ggml` and `engine/vendor/vst3sdk` submodules must contain files before building.

```sh
git clone --recursive https://github.com/semtex1987/HOT-Step-CPP.git
cd HOT-Step-CPP
docker buildx build --platform linux/amd64 --target runpod \
  --build-arg 'CUDA_ARCHS=75-virtual;80-virtual;86-real;89-real;90-real;120a-real' \
  --build-arg ENABLE_TRT=0 \
  -t YOUR_REGISTRY/hot-step-cpp:YOUR_VERSION --load .
```

Use an immutable version tag. `ENABLE_TRT=0` builds the GGML CUDA backend without the optional native TensorRT path; it avoids tying the RunPod image to a particular TensorRT package release. The model files are downloaded in the app's Model Manager after deployment, so they are not included in the image.

For a local GPU smoke test on an x86_64 Docker host:

```sh
docker run --rm --gpus all -p 3001:3001 \
  -v hot-step-workspace:/workspace \
  YOUR_REGISTRY/hot-step-cpp:YOUR_VERSION
curl -f http://localhost:3001/api/health
```

The health response should show an engine status other than `disconnected`. Build and smoke-test before pushing a locally built image. The GitHub workflow publishes its image after the build succeeds.

## Create the RunPod template

After the workflow succeeds and the image is pullable by RunPod, use **New Template** in the [RunPod console](https://console.runpod.io/user/templates). Enter these values:

| Setting | Value |
|---|---|
| Compute type | NVIDIA GPU |
| Container image | `ghcr.io/semtex1987/hot-step-cpp:runpod-release-v1.3.6-cuda12.8` for the upstream archive, or `ghcr.io/semtex1987/hot-step-cpp:sha-<full-commit-sha>` for the current source build |
| Container start command | Leave blank; the image starts the app |
| HTTP ports | `3001` |
| TCP ports | None required by the app |
| Container disk | At least 20 GB; increase if image size requires it |
| Volume mount path | `/workspace` |
| Volume size | Enough for the model packs and audio you plan to keep; 100 GB is a starting point |

Deploy the template on a GPU supported by the CUDA architectures in the image. Attach a persistent volume at `/workspace`. A [RunPod network volume](https://docs.runpod.io/storage/network-volumes) is preferable if you expect to replace Pods, because it can be attached to a new Pod in the same data center. RunPod exposes the app at `https://<pod-id>-3001.proxy.runpod.net` when HTTP port 3001 is enabled. [RunPod's template guide](https://docs.runpod.io/pods/templates/create-custom-template) describes the console fields.

The app itself does not provide user authentication. Treat the HTTP proxy link as access to your library and generation API; use a private access layer before sharing it or exposing sensitive data.

## Persistent layout

The RunPod image links its usual local paths into `/workspace` at startup:

| Volume path | Content |
|---|---|
| `/workspace/models` | GGUF and optional ONNX model files |
| `/workspace/adapters` | LoRA and LoKr adapters |
| `/workspace/data` | SQLite database, generated audio, training data and application state |
| `/workspace/logs` | Per-session server, engine, generation and training logs |
| `/workspace/config/.env` | Writable settings file in the release-based image |

The first launch works without preloaded models, but generation requires a model pack. Open the UI, go to Models, and download a compatible pack. If you already have model files, copy them to `/workspace/models` before starting.

Only port 3001 needs an HTTP proxy. The engine listens on loopback inside the container at 8085 and the UI reaches it through the Node server. For startup issues, inspect the Pod logs and `/workspace/logs`.
