# Building Director

Use the **Build Director** manual workflow on the intended commit. Enter a fresh version such as `1.0.0`. It builds four files: Windows, Linux and the two Mac downloads. The Windows and Linux packages must pass the private command, process cleanup and terminal checks, the Mac ones the check described under macOS. The workflow makes no release and needs no signing credentials or repository secrets. Check all four files. Then move `main` to the commit, make a draft release on it with the four files and `SHA256SUMS`, and publish it. In that order, because GitHub refuses a release whose commit changes workflow files that `main` does not have yet. The front page and About use the public releases of `Cipherweave/director` and expect tags like `v1.0.0`.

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

On Windows, the installer is `director-build/packages/Director-Setup-x64.exe`. On Linux, the file is `director-build/packages/Director-x64.AppImage`. The version is the first line of `src/director/whats-new.md`; `DIRECTOR_VERSION` overrides it. To compile the installer on Linux with NSIS, pass `--windows-dist /absolute/path/to/extracted/windows/electron` in place of `--dir`. Use the same x64 Electron version as the lockfile. A cross build still needs Windows testing.

Run these checks with `ORCA_BACKGROUND_LAUNCH=1`. Append `.exe` to the helper path on Windows.

```sh
node config/agent-map/tree.test.mjs director-build/runtime/resources/app/bin/director
node config/agent-map/usage.test.mjs --portable director-build/runtime/resources/app/bin/director
node config/agent-map/console.test.mjs director-build/runtime/resources/app/bin/director
```

On Windows and WSL a build stops while drive C: has less than 60 GB free; `DIRECTOR_BUILD_FREE_GB` sets another number. `build-room.mjs new <folder>` makes a folder for a build or a way back and writes `.director-made` into it: the tool's name and the folder's own path. `package.mjs <build>/windows` does the same when `<build>` does not exist yet or holds only a `COMMIT` file; any other folder that was already there gets no mark. `build-room.mjs installed <build> <copied installer>` checks the install and removes the copy from the Windows Temp folder. A test makes its temporary folder with `testFolder`, which removes it at the end, also after a failure; a folder left by a stopped run is removed later only when it carries the mark and the program that made it has ended (its number and its start are both compared). A build that fails removes its own unfinished part.

The app tests (`vitest run --config config/agent-map/vitest.config.mjs`) and the Go tests put everything they make into one such folder for the whole run, `/tmp/dt-…`. Run Go through `node config/agent-map/go.mjs test ./...` (any Go command works, always in `host`): it keeps compiled parts in `~/.cache/director-go-store` (in `director-go-store` inside `DIRECTOR_GO_STORE` when that is set), not in your own Go store, and empties that when it is over 1 GB and nothing else uses it (`DIRECTOR_GO_STORE_MB`, `DIRECTOR_GO_STORE`). Plain `go test` works too and leaves nothing in `/tmp`, but fills your own store. Never read an environment variable in a loop: Go writes a line for each reading under test.

Old builds go by themselves at the end of each full packaging run, except on CI. The newest finished one stays, and the way back from it: the installed one, or the one before it when the newest is installed, also when the installed one was changed or marked. When no package of the installed version is there, the last two stay. Of a build that is only the way back the installers stay; `runtime` and the unpacked app, which the installers hold too, go. A build is finished when `package.mjs` has written `.director-files` into it, a list of every file with its size and date. One goes only if it is marked, finished and unchanged, holds nothing else, has no file named `KEEP`, no agent of an open or closed tab points to it and no program uses it (Linux; Windows itself refuses to move one in use; on a Mac nothing goes). Changes, `KEEP` and programs are looked at again right before each one goes; the boards are read once, at the start of the clean-up. Only files on the list are deleted, one by one. What was removed and when is in `director-clean-up.log` beside the builds.

A folder an update script makes to go back to the version before follows the same rules. The script makes it with `build-room.mjs new <folder>` and calls `build-room.mjs finished <folder> <commit> <name>...` with the version it installs and the names of what it put there, again after the update for what that added. What is not named is never deleted and keeps the folder.

The app itself removes only one thing: the copies of a project that earlier versions made for helpers (new ones are not made). It looks at one closed helper's copy each half hour, first half an hour after its start, never while a build or test runs or waits or agents come back. The copy goes only on Linux or in Ubuntu, and only when all its commits are in the project's branch, it holds no changed, new or ignored file, stash, begun merge or series of patches, commit on no branch or other repository, no open or closed chat uses it, also none of a second Director (Dev) beside this one, no program works in it, it is mounted nowhere else, and no link leads into it from the project, its other work copies or the folder of all copies. Its branch stays. Each removal is in `signals.log` in the data folder.

A copy with a file that git reads through a filter always stays, also with Git LFS, because git does not show what the filter leaves out. A project that uses LFS therefore keeps its copies. This is asked of the rules as they are now: when a filter rule was taken out of `.gitattributes` later, nothing tells any more what it left out before.

What that look does not see, so it cannot keep a copy for it:

- a link from any other place on the disk, one deeper inside an installed package, one inside `.git` anywhere but in `hooks`, and a path that is only written in a settings file, as `core.hooksPath`;
- a link made in the last seconds, after the links were looked at; programs and chats are asked after them;
- programs of other users, and mounts and programs inside containers;
- a Director with its data elsewhere: of another user, or one on Windows and one inside Ubuntu.

The desktop uses only Director’s bundled entry points. The Go helper is the private command and owns one provider tree per session. Native Windows uses Windows Job Objects and ConPTY, which requires Windows 10 version 1809 or later. A Windows user who selects Ubuntu needs WSL interop, an Ubuntu distribution named Ubuntu, and access to Windows drives. The first start can install a missing program and sign in to it. Director types the program’s own command into a terminal tab after the person chooses the button, and closes the tab when the command succeeds.

The separate Ubuntu and WSLg development launcher still uses `bash config/agent-map/stage.sh /absolute/path/to/new/stage` and its `start.sh`. It retains the existing Python and util-linux requirements. The downloadable app includes its own process and terminal helper.

## macOS

A Mac download is built on a Mac, for that Mac's own processor (Apple silicon or Intel). It needs Node 24, the pnpm version in package.json, Go 1.25 and Apple's command line tools.

```sh
node config/agent-map/package-mac.mjs director-mac
```

The file is `director-mac/packages/Director-arm64.dmg` or `Director-x64.dmg`. The **Director on a Mac** workflow builds both, runs the helper's tests, then installs the download as a new person would (`mac-check.mjs`): the short PATH an app gets from Finder, both sign ins, a chat, a terminal, quitting, and a newer version over it. It uses stand ins for Claude and Codex. The Build Director workflow makes the same downloads, and the release step adds them to the draft before it is published.

Without a certificate the app is signed only for itself. macOS then refuses the first opening of a downloaded copy: the person opens it once, then chooses **Open Anyway** in System Settings → Privacy & Security. To remove that step, set these for the build. They need a paid Apple Developer account:

- `CSC_LINK` and `CSC_KEY_PASSWORD`: the Developer ID Application certificate. The build then also turns on the hardened runtime.
- `APPLE_API_KEY`, `APPLE_API_KEY_ID` and `APPLE_API_ISSUER`, or `APPLE_ID`, `APPLE_APP_SPECIFIC_PASSWORD` and `APPLE_TEAM_ID`: notarisation.

The signed and notarised path has never been run. Check it with Gatekeeper on a clean Mac before a release.

The data is in `~/Library/Application Support/Director/data`. macOS gives an orphan process to the system, never to the program that started it, so the helper follows a session's processes itself: see `host/family_darwin.go`.

Type check Director work with `npm run tc:director`: it checks only the Director part. The whole project (`npm run tc`) needs more memory than a heavy step gets.
