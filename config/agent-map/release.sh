#!/usr/bin/env bash
# Makes the two public downloads, their checksums and the release notes in a new folder.
# Nothing is uploaded: the last lines print the commands that would create the draft.
#   WINDOWS_DIST=/path/to/windows/electron bash config/agent-map/release.sh 1.0.0 /new/folder
set -euo pipefail
version=${1:?Give a version such as 1.0.0}
out=${2:?Give a new output folder}
: "${WINDOWS_DIST:?Set WINDOWS_DIST to the extracted Windows Electron files}"
cd "$(dirname "$0")/../.."
[[ $version =~ ^(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)$ ]] || { echo 'Use a version like 1.0.0' >&2; exit 1; }
[[ $out = /* && ! -e $out ]] || { echo 'Give the full path of a folder that does not exist yet' >&2; exit 1; }
test -z "$(git status --porcelain)" || { echo 'Commit or remove local changes first' >&2; exit 1; }
for tool in node go x86_64-w64-mingw32-gcc makensis sha256sum; do
  command -v "$tool" >/dev/null || { echo "Missing $tool" >&2; exit 1; }
done
grep -q 'Lovecast Inc.' LICENSE || { echo 'The licence of Orca is missing' >&2; exit 1; }
want=$(node -p "require('./node_modules/electron/package.json').version")
test "$(tr -d 'v\r\n' <"$WINDOWS_DIST/version")" = "$want" || { echo "WINDOWS_DIST must hold Electron $want" >&2; exit 1; }

node config/agent-map/build-room.mjs check
export DIRECTOR_VERSION=$version DIRECTOR_BACKGROUND_LAUNCH=1 CSC_IDENTITY_AUTO_DISCOVERY=false
mkdir -p "$out"
node config/agent-map/package.mjs "$out/build/windows" --windows-dist "$WINDOWS_DIST"
node config/agent-map/package.mjs "$out/build/linux"
helper=$out/build/linux/runtime/resources/app/bin/director
# The checks start their own helper: a Director they run inside must not answer for it.
clean=(env -u DIRECTOR_WINDOWS -u DIRECTOR_SOCKET -u DIRECTOR_CALLER -u DIRECTOR_CLI)
"${clean[@]}" node config/agent-map/tree.test.mjs "$helper"
"${clean[@]}" node config/agent-map/console.test.mjs "$helper"
"${clean[@]}" node config/agent-map/usage.test.mjs --portable "$helper"
for system in windows linux; do
  for file in LICENSE NOTICE.txt; do
    test -s "$out/build/$system/runtime/resources/app/$file" || { echo "$system has no $file" >&2; exit 1; }
  done
done
# A path of the building computer must not ship.
if grep -rIlF -- "$HOME" "$out"/build/*/packages/*-unpacked/resources/app; then
  echo 'These files name a folder of this computer' >&2
  exit 1
fi

mv "$out/build/windows/packages/Director-Setup-x64.exe" "$out/build/linux/packages/Director-x64.AppImage" "$out/"
(cd "$out" && sha256sum Director-Setup-x64.exe Director-x64.AppImage >SHA256SUMS)
# Only what this run built: the two downloads are out of it, and all checks are done.
rm -r -- "$out/build"
commit=$(git rev-parse HEAD)
cat >"$out/notes.md" <<NOTES
Work with Claude Code and Codex side by side, with a map of what each agent does and a shared checklist.

- **Windows 10 or 11:** \`Director-Setup-x64.exe\`
- **Linux:** \`Director-x64.AppImage\`

Director is not signed, so Windows shows “Windows protected your PC”. [What to check first, and the three install steps](https://github.com/Cipherweave/director/blob/v$version/README.md).

Built on [Orca](https://github.com/stablyai/orca) by Lovecast Inc. under the MIT licence.
NOTES
cat "$out/SHA256SUMS"
cat <<NEXT

Ready in $out, not published. Commit $commit.
After installing the Windows file on a real computer, and after pushing that commit:
  cd "$out"
  gh release create "v$version" Director-Setup-x64.exe Director-x64.AppImage SHA256SUMS \\
    --repo Cipherweave/director --target $commit --draft --title "Director $version" --notes-file notes.md
NEXT
