// Git where the folder is: for one inside Ubuntu, the git of Ubuntu, in its open shell.
import { runProcess } from '@director/process-host'
import { resolveWindowsPathExecutableIfPresent } from '@director/process-host/windows-path-executable'
import { buildWslExecArgs } from '../shared/shell/wsl/wsl-login-shell-command'
import { quotePosixShell } from '../shared/shell/launch/shell-argument-quoting'
import { hostPath } from './claims'
import { guestRunner } from './ubuntu-calls'

export type Result = { code: number | null; out: string; error: string }
export type Git = (folder: string, ...args: string[]) => Promise<Result>

const HOOK_LEFTOVERS = [
  'DIR',
  'WORK_TREE',
  'INDEX_FILE',
  'COMMON_DIR',
  'PREFIX',
  'OBJECT_DIRECTORY'
]
// Never asks for a password, and reading takes no lock the person's own git would trip over.
const GIT_SET = { LC_ALL: 'C', GIT_TERMINAL_PROMPT: '0', GIT_OPTIONAL_LOCKS: '0' }
const GIT_CLEAN = HOOK_LEFTOVERS.map((k) => `GIT_${k}`)
const GIT_TIMEOUT_MS = 300_000
const GIT_MAX_OUTPUT = 32 * 1024 * 1024
/** The argv of a git run in Ubuntu: the same for its own wsl.exe and for the open shell. */
export function ubuntuGitArgv(folder: string, args: string[]) {
  return [
    '/usr/bin/env',
    ...GIT_CLEAN.flatMap((k) => ['-u', k]),
    ...Object.entries(GIT_SET).map(([k, v]) => `${k}=${v}`),
    'git',
    '-C',
    folder,
    '-c',
    'core.quotePath=false',
    ...args
  ]
}
/** The same run as one command for the open Ubuntu shell (guest-exec.ts). */
export const ubuntuGitCommand = (folder: string, args: string[]) =>
  `exec ${ubuntuGitArgv(folder, args).map(quotePosixShell).join(' ')}`

const isUbuntu = (folder: string) =>
  process.platform === 'win32' && folder.startsWith('/') && !folder.startsWith('//')

/** Runs a command of the shell in a folder inside Ubuntu or on Linux. null: it could not be asked. */
async function there(folder: string, command: string) {
  if (!isUbuntu(folder) && process.platform !== 'linux') {
    return null
  }
  const whole = `cd ${quotePosixShell(hostPath(folder, false))} && ${command}`
  return (
    isUbuntu(folder)
      ? guestRunner('Ubuntu').run(whole, { timeoutMs: 60_000 })
      : runProcess({ program: '/bin/sh', args: ['-c', whole], timeoutMs: 60_000 })
  ).catch(() => null)
}
/** What such a command says, or undefined when it failed or was cut short. */
export async function askThere(folder: string, command: string): Promise<string | undefined> {
  const r = await there(folder, command)
  return r && r.code === 0 && !r.timedOut && !r.outputTruncated ? r.stdout : undefined
}

/**
 * Is there a `.git` in a folder below, for a folder inside Ubuntu or on Linux: one search there, not
 * a read from here for each of thousands of folders. undefined: not known. null: not asked, it is
 * a folder of Windows or a Mac, or the shell of Ubuntu does not run.
 */
export async function innerGitSearch(folder: string): Promise<boolean | undefined | null> {
  const r = await there(folder, 'exec find . -path ./.git -prune -o -name .git -print -quit')
  if (!r) {
    return null
  }
  return r.stdout.trim() ? true : r.code === 0 && !r.timedOut ? false : undefined
}

/** On Windows: found once, not searched in every PATH folder at each call. */
let gitFile: string | null = null
/** Runs where the folder is: for one inside Ubuntu, the git of Ubuntu. */
export const git: Git = async (folder, ...args) => {
  const all = ['-c', 'core.quotePath=false', ...args]
  const inUbuntu = isUbuntu(folder)
  if (inUbuntu) {
    // In the Ubuntu shell that stays open: no wsl.exe, conhost.exe and wslhost.exe per call.
    const via = await guestRunner('Ubuntu')
      .run(ubuntuGitCommand(folder, args), {
        timeoutMs: GIT_TIMEOUT_MS,
        maxOutputBytes: GIT_MAX_OUTPUT
      })
      .catch(() => null)
    if (via) {
      const whole = !via.timedOut && !via.outputTruncated
      return { code: whole ? via.code : null, out: via.stdout, error: via.stderr }
    }
  }
  const spec = inUbuntu
    ? {
        program: `${process.env.SystemRoot}\\System32\\wsl.exe`,
        args: buildWslExecArgs('Ubuntu', ubuntuGitArgv(folder, args))
      }
    : {
        program: (gitFile ??= resolveWindowsPathExecutableIfPresent('git')) ?? 'git',
        args: all,
        cwd: hostPath(folder),
        env: {
          ...process.env,
          ...Object.fromEntries(GIT_CLEAN.map((k) => [k, undefined])),
          ...GIT_SET
        }
      }
  try {
    const r = await runProcess({
      ...spec,
      timeoutMs: GIT_TIMEOUT_MS,
      maxOutputBytes: GIT_MAX_OUTPUT
    })
    // Half an answer is no answer.
    const whole = !r.timedOut && !r.outputTruncated && !r.stdoutTruncated
    return { code: whole ? r.code : null, out: r.stdout, error: r.stderr }
  } catch (error) {
    // It may have moved: searched again next time.
    gitFile = null
    return { code: null, out: '', error: String(error) }
  }
}
