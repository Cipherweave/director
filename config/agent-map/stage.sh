#!/bin/bash
set -euo pipefail
umask 077
cd "$(dirname "${BASH_SOURCE[0]}")/../.."
base=${1:?Provide an empty stage path}
[[ "$base" = /* && ! -e "$base" ]]
node config/agent-map/build-room.mjs check
mkdir -p "$base/runtime/resources/app" "$base/bin"
for file in node_modules/electron/dist/*; do
  [[ ${file##*/} == resources ]] || cp -a "$file" "$base/runtime/"
done
mv "$base/runtime/electron" "$base/runtime/director-desktop"
install -m 700 config/agent-map/start.sh "$base/"
install -m 700 config/agent-map/{agent,director,supervise.py} "$base/bin/"
(cd config/agent-map/host && CGO_ENABLED=0 go build -trimpath -ldflags="-s -w" -o "$base/bin/shell-host" .)
suffix=''
args=()
case ${2:-} in
 --dev) suffix=-dev; args=(--dev) ;;
 '') ;;
 *) exit 2 ;;
esac
cp -a "config/agent-map/icons$suffix" "$base/icons"
install -m 600 "design/agent-map/director$suffix.svg" "$base/icons/director.svg"
node config/agent-map/build.mjs "$base" "${args[@]}"
printf '%s\n' "director$suffix.private.v1" > "$base/.director-install"
