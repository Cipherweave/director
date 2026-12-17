#!/usr/bin/env bash
set -euo pipefail
umask 077
cd "$(dirname -- "${BASH_SOURCE[0]}")/../.."
base="${1:?Provide the staged release directory}"
resources="$base/runtime/resources"
app="$resources/app"
mkdir -p "$base/archive/out"
cp "$app/package.json" "$base/archive/"
cp -al "$app/out/main" "$app/out/preload" "$app/out/renderer" "$base/archive/out/"
ln -sfn app "$resources/app.asar.unpacked"
ln -sfn "$PWD/node_modules" "$resources/node_modules"
node_modules/.bin/asar pack "$base/archive" "$resources/app.asar"
