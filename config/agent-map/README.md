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

On Windows and WSL a build stops while drive C: has less than 60 GB free; `DIRECTOR_BUILD_FREE_GB` sets another number. `build-room.mjs new <build>` makes a build folder and writes `.director-made` into it: the tool's name and the folder's own path. `package.mjs <build>/windows` does the same when `<build>` does not exist yet, so do not make that folder by hand; one that was already there gets no mark. `build-room.mjs passed <build>` keeps a finished build and the one before it and removes older ones that carry that mark; an older folder with a `COMMIT` file but no matching mark stays and is only listed. `build-room.mjs installed <build> <copied installer>` checks the install and removes the copy from the Windows Temp folder. A test makes its temporary folder with `testFolder`, which removes it at the end, also after a failure; a folder left by a stopped run is removed later only when it carries the mark.

The desktop uses only Director’s bundled entry points. The Go helper is the private command and owns one provider tree per session. Native Windows uses Windows Job Objects and ConPTY, which requires Windows 10 version 1809 or later. A Windows user who selects Ubuntu needs WSL interop, an Ubuntu distribution named Ubuntu, and access to Windows drives. The first start can install a missing program and sign in to it. Director types the program’s own command into a terminal tab after the person chooses the button, and closes the tab when the command succeeds.

The separate Ubuntu and WSLg development launcher still uses `bash config/agent-map/stage.sh /absolute/path/to/new/stage` and its `start.sh`. It retains the existing Python and util-linux requirements. The downloadable app includes its own process and terminal helper.

## macOS

A Mac download is built on a Mac, for that Mac's own processor (Apple silicon or Intel). It needs Node 24, the pnpm version in package.json, Go 1.25 and Apple's command line tools.

```sh
node config/agent-map/package-mac.mjs director-mac
```

The file is `director-mac/packages/Director-arm64.dmg` or `Director-x64.dmg`. The **Director on a Mac** workflow builds both, runs the helper's tests, then installs the download as a new person would (`mac-check.mjs`): the short PATH an app gets from Finder, both sign ins, a chat, a terminal, quitting, and a newer version over it. It uses stand ins for Claude and Codex. The Build Director workflow makes the same downloads, and leaves them out of the draft.

Without a certificate the app is signed only for itself. macOS then refuses the first opening of a downloaded copy: the person opens it once, then chooses **Open Anyway** in System Settings → Privacy & Security. To remove that step, set these for the build. They need a paid Apple Developer account:

- `CSC_LINK` and `CSC_KEY_PASSWORD`: the Developer ID Application certificate. The build then also turns on the hardened runtime.
- `APPLE_API_KEY`, `APPLE_API_KEY_ID` and `APPLE_API_ISSUER`, or `APPLE_ID`, `APPLE_APP_SPECIFIC_PASSWORD` and `APPLE_TEAM_ID`: notarisation.

The signed and notarised path has never been run. Check it with Gatekeeper on a clean Mac before a release.

The data is in `~/Library/Application Support/Director/data`. macOS gives an orphan process to the system, never to the program that started it, so the helper follows a session's processes itself: see `host/family_darwin.go`.

Type check Director work with `npm run tc:director`: it checks only the Director part. The whole project (`npm run tc`) needs more memory than a heavy step gets.
