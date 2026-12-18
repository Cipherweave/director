#!/bin/bash
set -euo pipefail
umask 077
cd "$(dirname "${BASH_SOURCE[0]}")/../.."
base=${1:?Provide an empty stage path}
[[ "$base" = /* && ! -e "$base" ]]
mkdir -p "$base/runtime/resources/app" "$base/bin"
for file in node_modules/electron/dist/*; do
  [[ ${file##*/} == resources ]] || cp -a "$file" "$base/runtime/"
done
mv "$base/runtime/electron" "$base/runtime/director-desktop"
install -m 700 config/agent-map/start.sh "$base/"
install -m 700 config/agent-map/{agent,director,supervise.py} "$base/bin/"
(cd config/agent-map/host && CGO_ENABLED=0 go build -trimpath -ldflags="-s -w" -o "$base/bin/shell-host" .)
cp -a config/agent-map/icons "$base/"
install -m 600 design/agent-map/director.svg "$base/icons/"
node config/agent-map/build.mjs "$base"
printf '%s\n' 'director.private.v1' > "$base/.director-install"
