# Building Director

Use the **Build Director** manual workflow on the intended commit. Enter a fresh version such as `1.0.0`. Windows and Ubuntu build independent x64 packages. Both must pass the private command, process cleanup and terminal checks before the release job can create a draft. The draft uses GitHub’s temporary workflow token. No signing credentials or repository secrets are needed. Check both artifacts before publishing. The front page and About use the public releases of `Cipherweave/director` and expect tags like `v1.0.0`.

## Preparing a release on Linux

`release.sh` builds both downloads from a clean, committed checkout, runs the helper checks, and writes `SHA256SUMS` and the release notes beside them. It never uploads anything. It prints the commands that would create the draft.

```sh
WINDOWS_DIST=/absolute/path/to/extracted/windows/electron \
  bash config/agent-map/release.sh 1.0.0 /absolute/path/to/new/folder
```

It needs the tools for a cross build listed below. Install the Windows file on a real Windows computer before publishing the draft.

## Local builds

Use Node 24, the pnpm version in package.json, Go 1.25 and an x64 host. Windows also uses NSIS 3 in its standard Program Files (x86) folder. From the checkout root, use fresh destination paths for each build.

```sh
pnpm install --frozen-lockfile --ignore-scripts
node node_modules/electron/install.js
node config/agent-map/package.mjs director-preview --dir
node config/agent-map/package.mjs director-build
```

On Windows, the installer is `director-build/packages/Director-Setup-x64.exe`. On Linux, the file is `director-build/packages/Director-x64.AppImage`. Set `DIRECTOR_VERSION` before building to override the local default 1.0.0. To compile the installer on Linux with NSIS, pass `--windows-dist /absolute/path/to/extracted/windows/electron` in place of `--dir`. Use the same x64 Electron version as the lockfile. A cross build still needs Windows testing.

Run these checks with `ORCA_BACKGROUND_LAUNCH=1`. Append `.exe` to the helper path on Windows.

```sh
node config/agent-map/tree.test.mjs director-build/runtime/resources/app/bin/director
node config/agent-map/usage.test.mjs --portable director-build/runtime/resources/app/bin/director
node config/agent-map/console.test.mjs director-build/runtime/resources/app/bin/director
```

The desktop uses only Director’s bundled entry points. The Go helper is the private command and owns one provider tree per session. Native Windows uses Windows Job Objects and ConPTY, which requires Windows 10 version 1809 or later. A Windows user who selects Ubuntu needs WSL interop, an Ubuntu distribution named Ubuntu, and access to Windows drives. The first start can install a missing program and sign in to it. Director types the program’s own command into a terminal tab after the person chooses the button, and closes the tab when the command succeeds.

The separate Ubuntu and WSLg development launcher still uses `bash config/agent-map/stage.sh /absolute/path/to/new/stage` and its `start.sh`. It retains the existing Python and util-linux requirements. The downloadable app includes its own process and terminal helper.

## macOS

A macOS release needs a Darwin process and terminal helper, appropriate Intel and Apple silicon packaging, a Developer ID signature for the app and nested executables, hardened runtime entitlements, notarisation and stapling. Verify the result with Gatekeeper on a clean Mac. This workflow has no macOS build.
