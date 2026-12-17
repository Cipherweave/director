#!/usr/bin/env bash
set -euo pipefail
umask 077
cd "$(dirname "${BASH_SOURCE[0]}")"
root=$(mktemp -d)
export HOME="$root" ORCA_BACKGROUND_LAUNCH=1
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
export ORCA_MAP_ROOT="$root/data" ORCA_MAP_TERMINAL_HOME="$HOME" ORCA_MAP_TERMINAL_PATH="$root/other:/usr/bin:/bin" ORCA_MAP_CLAUDE="$root/other/claude" ORCA_CLI_BIN_DIR="$root/other"
"$root/data/programs/claude" || { echo "isolation failed, installed calls $(wc -l <"$root/calls")";exit 1; }
test ! -e "$root/calls"
mv "$root/bin/director" "$root/bin/absent"
if "$root/data/programs/claude" 2>"$root/missing"; then exit 10;fi
grep -qi 'Director command' "$root/missing"
test ! -e "$root/calls"
echo 'No fallback, absent command and stopped runtime rejected'
