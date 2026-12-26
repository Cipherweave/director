#!/bin/bash
set -euo pipefail
umask 077
base=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd -P)
for key in ${!ORCA_@} ${!DIRECTOR_@}; do
  if [[ $key != DIRECTOR_BACKGROUND_LAUNCH && $key != ORCA_BACKGROUND_LAUNCH && $key != DIRECTOR_SIGNALS ]];then unset "$key";fi
done
IFS=: read -ra dirs <<<"$PATH"
clean=
for dir in "${dirs[@]}"; do
  [[ "$dir" = /* ]] || continue
  case "${dir,,}/" in
    */orca/*|*/orca-ide/*|*/orca-dev/*|*/orca.app/*|*/orca-agent-map/*|*/.orca/*|*/orca\ ide/*) continue ;;
  esac
  if [[ -x "$dir/orca" || -x "$dir/orca-ide" || -x "$dir/orca-dev" ]]; then continue; fi
  clean="${clean:+$clean:}$dir"
done
export PATH="${clean:-/usr/bin:/bin}"
export DIRECTOR_MAP_ROOT="$base/data"
export DIRECTOR_MAP_TERMINAL_HOME="$HOME" DIRECTOR_MAP_TERMINAL_PATH="$PATH"
for key in XDG_CONFIG_HOME XDG_CACHE_HOME XDG_DATA_HOME XDG_STATE_HOME CLAUDE_CONFIG_DIR CODEX_HOME TMPDIR;do
  if [[ -n ${!key:-} ]];then export "DIRECTOR_MAP_TERMINAL_$key=${!key}";fi
  unset "$key"
done
export HOME="$base/data/home" TMPDIR="$base/data/tmp"
export XDG_CONFIG_HOME="$HOME/.config" XDG_CACHE_HOME="$HOME/.cache" XDG_DATA_HOME="$HOME/.local/share" XDG_STATE_HOME="$HOME/.local/state"
mkdir -p "$HOME" "$TMPDIR" "$base/data/programs" "$base/data/director"
for name in claude codex;do
  if binary=$(type -P "$name") && [[ $binary = /* ]]; then
    export "DIRECTOR_MAP_${name^^}=$binary"
    ln -sfn "$base/bin/agent" "$base/data/programs/$name"
  fi
done
export PATH="$base/bin:$PATH"
unset ELECTRON_RUN_AS_NODE ELECTRON_RENDERER_URL NODE_OPTIONS NODE_PATH
cd "$base"
if [[ -n ${WSL_DISTRO_NAME:-} && -S /mnt/wslg/runtime-dir/wayland-0 && -n ${DISPLAY:-} ]]; then
  # Match Weston's pointer size and use XWayland for frame resizing.
  export XCURSOR_SIZE="${XCURSOR_SIZE:-16}"
  set -- --ozone-platform=x11 "$@"
fi
exec "$base/runtime/director-desktop" "$@"
