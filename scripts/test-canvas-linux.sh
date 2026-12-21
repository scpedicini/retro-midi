#!/usr/bin/env bash
# Local Ubuntu playback check. Only the dependency manifests go into the image.
set -euo pipefail
cd "$(dirname "$0")/.."
roms=${RETROMIDI_SC55_ROMS:?Set RETROMIDI_SC55_ROMS to the absolute path of the SC-55 ZIP}
[[ "$roms" = /* && -f "$roms" ]] || { echo "Expected an absolute path to a ROM ZIP" >&2; exit 1; }
for engine in engines sc55; do
  test -f "web/engines/dist/$engine.wasm" || { echo "Run pnpm engines in web/ first" >&2; exit 1; }
done

version=$(node -p "require('./web/package.json').devDependencies.playwright")
manager=$(node -p "require('./web/package.json').packageManager")
image="retromidi-local-playwright:$version"
context=$(mktemp -d)
trap 'rm -f "$context/package.json" "$context/pnpm-lock.yaml"; rmdir "$context"' EXIT
cp web/package.json web/pnpm-lock.yaml "$context/"
docker build -t "$image" --build-arg "VERSION=$version" --build-arg "MANAGER=$manager" -f - "$context" <<'DOCKER'
ARG VERSION
FROM mcr.microsoft.com/playwright:v${VERSION}-noble
ARG MANAGER
WORKDIR /repo/web
COPY package.json pnpm-lock.yaml ./
RUN npm install -g "$MANAGER" && pnpm install --frozen-lockfile
RUN apt-get update -qq && DEBIAN_FRONTEND=noninteractive apt-get install -y --no-install-recommends pulseaudio pulseaudio-utils
DOCKER

# Supply the current working files at runtime. Vite writes caches only inside the container.
COPYFILE_DISABLE=1 tar --no-xattrs -cf - web/{index.html,src,tests,samples,engines/dist,public,tsconfig.json,playwright.config.ts,vite.config.ts} \
  assets/glyphs.txt tests/fixtures/{dual.mid,scale.mid,golden.json,golden-sc55.json} Sources/RetroMIDI/SoundCanvasROMs.swift |
  docker run --rm --init -i --network none --shm-size=1g \
    -v "$roms:/rom.zip:ro" -e RETROMIDI_SC55_ROMS=/rom.zip "$image" bash -ec '
      tar xf - -C /repo
      pulseaudio --start --exit-idle-time=-1
      pactl list short sinks
      exec pnpm exec playwright test tests/browser/canvas.spec.ts "$@"
    ' bash "$@"
