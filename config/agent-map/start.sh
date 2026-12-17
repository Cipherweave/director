#!/usr/bin/env bash
set -euo pipefail
umask 077
base=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd -P)
export ORCA_MAP_ROOT="$base/data"
export ORCA_MAP_TERMINAL_HOME="$HOME"
export ORCA_MAP_TERMINAL_PATH="$PATH"
for key in XDG_CONFIG_HOME XDG_CACHE_HOME XDG_DATA_HOME XDG_STATE_HOME CLAUDE_CONFIG_DIR CODEX_HOME; do
  if [[ -n ${!key:-} ]]; then export "ORCA_MAP_TERMINAL_$key=${!key}"; fi
  unset "$key"
done
export HOME="$ORCA_MAP_ROOT/home"
export XDG_CONFIG_HOME="$HOME/.config" XDG_CACHE_HOME="$HOME/.cache"
export XDG_DATA_HOME="$HOME/.local/share" XDG_STATE_HOME="$HOME/.local/state"
export TMPDIR="$ORCA_MAP_ROOT/tmp" ORCA_USER_DATA_PATH="$ORCA_MAP_ROOT/profile"
export ORCA_CLI_BIN_DIR="$base/bin"
mkdir -p "$HOME" "$XDG_CONFIG_HOME" "$XDG_CACHE_HOME" "$XDG_DATA_HOME" "$XDG_STATE_HOME" "$TMPDIR" "$ORCA_USER_DATA_PATH" "$ORCA_MAP_ROOT/programs"
for name in claude codex; do
  if binary=$(PATH="$ORCA_MAP_TERMINAL_PATH" type -P "$name"); then
    export "ORCA_MAP_${name^^}=$binary"
    ln -sfn "$base/bin/agent" "$ORCA_MAP_ROOT/programs/$name"
  fi
done
export PATH="$ORCA_MAP_ROOT/programs:$base/bin:$PATH"
unset ELECTRON_RUN_AS_NODE ELECTRON_RENDERER_URL NODE_OPTIONS ORCA_DEV_USER_DATA_PATH ORCA_CLI_LAUNCH_REDIRECTED ORCA_DEV_RENDERER_PORT
cd "$base"
exec "$base/runtime/orca-agent-map" "$@"
