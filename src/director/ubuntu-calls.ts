// Director's own short calls into Ubuntu go to one shell that stays open there (guest-exec.ts),
// not to a new wsl.exe each: on Windows each of those brings conhost.exe and wslhost.exe, and the
// antivirus checks every one of those launches.
import { join } from 'node:path'
import { runProcess, spawnProcess } from '@director/process-host'
import {
  WSL_COMMAND_LOOP_ARGV0,
  WSL_COMMAND_LOOP_SCRIPT
} from '../main/wsl/execution/wsl-command-loop'
import { quotePosixShell } from '../shared/shell/launch/shell-argument-quoting'
import { buildWslExecArgs } from '../shared/shell/wsl/wsl-login-shell-command'
import { createGuestRunner, type GuestRunner } from './guest-exec'
import {
  bin,
  cli,
  guest,
  launchProgram,
  root,
  shellEnvironment,
  socket,
  stopProgram
} from './runtime'
import type { Program } from './shared'
import { patience } from './start-aside'
import { linuxFolder } from './ubuntu'

const runners = new Map<string, GuestRunner>()
let exitHooked = false

/** The one shell runner of this distro, started on first use. */
export function guestRunner(distro: string): GuestRunner {
  let runner = runners.get(distro)
  if (!runner) {
    runner = createGuestRunner({
      spawnLoop: (marker) =>
        spawnProcess({
          program: `${process.env.SystemRoot}\\System32\\wsl.exe`,
          args: buildWslExecArgs(distro, [
            'sh',
            '-c',
            WSL_COMMAND_LOOP_SCRIPT,
            WSL_COMMAND_LOOP_ARGV0,
            marker
          ]),
          stdio: 'pipe'
        })
    })
    runners.set(distro, runner)
    if (!exitHooked) {
      exitHooked = true
      // stdin EOF ends a loop by itself; this also ends one busy with a command.
      process.once('exit', disposeGuestRunners)
    }
  }
  return runner
}

export function disposeGuestRunners() {
  for (const runner of runners.values()) {
    runner.dispose()
  }
  runners.clear()
}

const ubuntuSpec = (folder: string, args: string[], token?: string) =>
  shellEnvironment().ubuntu(folder, args, token)
/** The guest shell could not turn a Windows path into an Ubuntu one: the call goes direct. */
export const GUEST_PATHS_FAILED = 211
/**
 * The same helper call as `ubuntu()`, as one command for the open Ubuntu shell (guest-exec.ts).
 * The variables WSLENV would carry are set in the command; its /p paths come from wslpath, which
 * translates them the same way. Only for a folder already inside Ubuntu (no translation of it).
 * Never with a caller token: the command text is a process argument in Ubuntu, which any process
 * there can read, so a call with a token keeps its own wsl.exe and gets it through WSLENV.
 */
export function ubuntuCommand(folder: string, args: string[]) {
  const guestFolder = linuxFolder(folder)
  if (!guestFolder) {
    return undefined
  }
  const q = quotePosixShell
  const vars = [
    'DIRECTOR_WINDOWS="$w"',
    'DIRECTOR_GUEST="$g"',
    `DIRECTOR_FOLDER=${q(guestFolder)}`,
    'DIRECTOR_DATA="$d"',
    `DIRECTOR_SOCKET=${q(socket)}`,
    `WSLENV=${q('DIRECTOR_WINDOWS/up:DIRECTOR_GUEST/up:DIRECTOR_FOLDER/u:DIRECTOR_DATA/up:DIRECTOR_SOCKET')}`
  ]
  return [
    `w=$(wslpath -u ${q(cli)}) && g=$(wslpath -u ${q(join(bin, 'ubuntu/director'))}) && d=$(wslpath -u ${q(root)}) && [ -n "$w" ] && [ -n "$g" ] && [ -n "$d" ] || exit ${GUEST_PATHS_FAILED}`,
    `${vars.join(' ')} exec "$g" ${['--host', args[0], 'guest', ...args.slice(1)].map(q).join(' ')}`
  ].join('\n')
}
type Ran = { code: number | null; stdout: string; stderr: string; timedOut: boolean }
let helperDirect = false
/**
 * A short helper call in Ubuntu without a caller token (discover) in the open Ubuntu shell, so no
 * wsl.exe starts for it; one with a token (ping) runs as before. These calls only read, so one the shell could not answer is asked again the old way, and
 * when that one passes the shell is not used for them again.
 */
export async function runUbuntu(
  folder: string,
  args: string[],
  timeoutMs: number,
  token?: string,
  shell: GuestRunner = guestRunner('Ubuntu'),
  direct: (spec: ReturnType<typeof ubuntuSpec> & { timeoutMs: number }) => Promise<Ran> = runProcess
): Promise<Ran> {
  const command = helperDirect || token ? undefined : ubuntuCommand(folder, args)
  const via = command ? await shell.run(command, { timeoutMs }).catch(() => null) : null
  if (via && via.code === 0 && !via.outputTruncated) {
    return via
  }
  const r = await direct({ ...ubuntuSpec(folder, args, token), timeoutMs })
  if (via && via.code !== GUEST_PATHS_FAILED && r.code === 0 && !helperDirect) {
    helperDirect = true
    console.warn(
      `[director] Ubuntu helper calls run one wsl.exe each: the shell answered ${via.code}`
    )
  }
  return r
}

/**
 * One question to Claude or Codex that they answer and end (usage, version, sign-in). In Ubuntu the
 * open shell asks it: starting a wsl.exe holds the window for seconds while the disk is busy.
 */
export async function askProgram(
  folder: string,
  agent: Program,
  args: string[],
  timeoutMs: number,
  mode: 'list' | 'auth' = 'list',
  shell?: GuestRunner,
  /** Its program may take long to close: a whole answer is taken at once. */
  whole?: (stdout: string) => boolean
) {
  const command = guest(folder) ? ubuntuCommand(folder, [mode, agent, ...args]) : undefined
  if (command) {
    const via = await (shell ?? guestRunner('Ubuntu')).run(command, { timeoutMs }).catch(() => null)
    if (via && via.code !== GUEST_PATHS_FAILED) {
      return via
    }
  }
  const child = launchProgram(folder, agent, args, mode)
  return new Promise<{ stdout: string; stderr: string }>((resolve) => {
    const said = { stdout: '', stderr: '' }
    const finish = () => {
      enough()
      resolve(said)
    }
    const enough = patience(child, timeoutMs, () => {
      stopProgram(child)
      finish()
    })
    for (const key of ['stdout', 'stderr'] as const) {
      child[key].on('data', (d) => {
        said[key] = (said[key] + d).slice(0, 1 << 20)
        if (key === 'stdout' && whole?.(said.stdout)) {
          stopProgram(child)
          finish()
        }
      })
    }
    child.on('error', finish).on('close', finish)
    child.stdin.on('error', () => undefined)
    child.stdin.end()
  })
}
