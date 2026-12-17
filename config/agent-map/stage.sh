#!/usr/bin/env bash
set -euo pipefail
umask 077
cd "$(dirname -- "${BASH_SOURCE[0]}")/../.."
base="${1:?Provide a private output directory}"
app="$base/runtime/resources/app"
mkdir -p "$app/out" "$base/bin"
for file in node_modules/electron/dist/*; do
  [[ ${file##*/} == resources ]] || cp -a "$file" "$base/runtime/"
done
mv "$base/runtime/electron" "$base/runtime/orca-agent-map"
install -m 700 "native/provider-exec/.build/linux-$(node -p process.arch)/orca-provider-exec" "$base/bin/"
for folder in main preload renderer cli shared; do
  cp -a "out/$folder" "$app/out/"
done
cp out/package.json "$app/out/"
node -e "console.log(JSON.stringify({name:'orca-agent-map',productName:'Orca Agent Map',version:require('./package.json').version,main:'out/main/index.js',private:true}))" >"$app/package.json"
ln -sfn "$PWD/node_modules" "$app/node_modules"
ln -sfn "$PWD/resources" "$app/resources"
for source in "$PWD"/resources/*; do ln -sfn "$source" "$base/runtime/resources/"; done
install -m 700 config/agent-map/start.sh "$base/"
install -m 700 config/agent-map/{agent,orca} "$base/bin/"
ln -sfn "$base/bin" "$base/runtime/resources/bin"
bash config/agent-map/archive.sh "$base"
