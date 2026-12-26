#!/usr/bin/env bash
set -euo pipefail
umask 077
cd "$(dirname "${BASH_SOURCE[0]}")"
root=$(mktemp -d)
trap 'rm -rf "$root"' EXIT
export HOME="$root" DIRECTOR_BACKGROUND_LAUNCH=1
mkdir -p "$root/bin" "$root/data/programs" "$root/other"
cp agent "$root/bin/"
if test -f director; then cp director "$root/bin/"; fi
ln -s "$root/bin/agent" "$root/data/programs/claude"
for name in orca orca-ide orca-dev; do
  printf '#!/bin/bash\necho "$0" >>"$HOME/calls"\n' >"$root/other/$name"
done
cat >"$root/other/claude" <<'PROVIDER'
#!/bin/bash
set -eu
if [[ ${DIRECTOR_CLI:-} != "$HOME/bin/director" ]];then orca orchestration resources; exit 7;fi
test "$(command -v director)" = "$DIRECTOR_CLI"
if "$DIRECTOR_CLI" orchestration resources 2>"$HOME/error";then exit 9;fi
grep -qi 'Director is not running' "$HOME/error"
PROVIDER
chmod 700 "$root/other/"*
export DIRECTOR_MAP_ROOT="$root/data" DIRECTOR_MAP_TERMINAL_HOME="$HOME" DIRECTOR_MAP_TERMINAL_PATH="$root/other:/usr/bin:/bin" DIRECTOR_MAP_CLAUDE="$root/other/claude" DIRECTOR_CLI_BIN_DIR="$root/other"
"$root/data/programs/claude" || { echo "isolation failed, installed calls $(wc -l <"$root/calls")";exit 1; }
test ! -e "$root/calls"
mv "$root/bin/director" "$root/bin/absent"
if "$root/data/programs/claude" 2>"$root/missing"; then exit 10;fi
grep -qi 'Director command' "$root/missing"
test ! -e "$root/calls"
echo 'No fallback, absent command and stopped runtime rejected'
mkdir -p "$root/runtime" "$root/Windows Programs/ORCA/bin" "$root/old-bin" "$root/normal"
cp start.sh "$root/"
cp "$root/other/orca-ide" "$root/old-bin/"
cat >"$root/runtime/director-desktop" <<'DESKTOP'
#!/bin/bash
set -eu
exec "$DIRECTOR_MAP_ROOT/programs/claude"
DESKTOP
cat >"$root/normal/claude" <<'PROGRAM'
#!/bin/bash
set -eu
test "$PATH" = "$HOME/bin:$HOME/normal:/usr/bin:/bin"
test "$(command -v director)" = "$DIRECTOR_CLI"
PROGRAM
chmod 700 "$root/runtime/director-desktop" "$root/normal/claude"
mv "$root/bin/absent" "$root/bin/director"
PATH="$root/Windows Programs/ORCA/bin:$root/old-bin:$root/normal:/usr/bin:/bin" bash "$root/start.sh"
echo 'Provider PATH excludes other installations'
