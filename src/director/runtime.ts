import { product, slug } from './channel'
import { linuxFolder } from './ubuntu'
import { launchStaged } from './legacy'
import { randomUUID } from 'node:crypto'
import * as fs from 'node:fs'
import { homedir } from 'node:os'
import { delimiter, isAbsolute, join, relative, resolve, sep } from 'node:path'
import { runProcess, spawnProcess } from '@orca/process-host'
import { resolveWindowsCmdShim } from '../packages/process-host/src/windows-cmd-shim-resolution'
import { buildWslExecArgs } from '../shared/shell/wsl/wsl-login-shell-command'
import type { Program, View } from './shared'
export const portable = process.env.DIRECTOR_PACKAGED === '1'
export const windows = process.platform === 'win32'
const env = process.env
export const terminalHome = portable ? homedir() : env.ORCA_MAP_TERMINAL_HOME!
export const root = portable
  ? join(
      windows ? env.LOCALAPPDATA! : join(terminalHome, '.local/share'),
      windows ? product : `${slug}-appimage`,
      'data',
      ...(windows &&
      (env.ORCA_BACKGROUND_LAUNCH === '1' || process.argv.includes('--director-mouse-check'))
        ? process.argv
            .filter((arg) => /^--director-check=[0-9a-f]{32}$/.test(arg))
            .slice(0, 1)
            .map((arg) => arg.slice(2))
        : [])
    )
  : env.ORCA_MAP_ROOT!
const bin = portable ? join(__dirname, 'bin') : resolve(root, '../bin')
export const cli = join(bin, windows ? 'director.exe' : 'director')
export const socket = windows
  ? `\\\\.\\pipe\\director-${randomUUID()}`
  : join(root, 'director.sock')
const foreign =
  /(?:^|[\\/])(?:\.?orca(?:[ -](?:dev|ide|agent-map)|\.app)?|wsl-managed-cli)(?:[\\/]|$)/i
const original = portable ? env.PATH : env.ORCA_MAP_TERMINAL_PATH
function pathEntries() {
  const extra = windows
    ? [
        join(terminalHome, '.local/bin'),
        join(terminalHome, '.codex/bin'),
        join(env.APPDATA!, 'npm'),
        join(env.LOCALAPPDATA!, 'Microsoft/WinGet/Links'),
        join(env.LOCALAPPDATA!, 'Microsoft/WindowsApps'),
        join(env.ProgramFiles ?? 'C:\\Program Files', 'WinGet/Links'),
        join(env.ProgramFiles ?? 'C:\\Program Files', 'nodejs')
      ]
    : [
        join(terminalHome, '.local/bin'),
        join(terminalHome, '.codex/bin'),
        join(terminalHome, '.npm-global/bin'),
        '/usr/local/bin',
        '/usr/bin',
        '/bin'
      ]
  return [...new Set([...(original ?? '').split(delimiter), ...extra])].filter((dir) => {
    if (
      !isAbsolute(dir) ||
      foreign.test(dir) ||
      dir.includes(delimiter) ||
      dir === bin ||
      dir.startsWith(env.APPDIR || '\0')
    ) {
      return false
    }
    try {
      if (foreign.test(fs.realpathSync(dir))) {
        return false
      }
    } catch {
      return false
    }
    return !['orca', 'orca-ide', 'orca-dev'].some((n) =>
      (windows ? ['.exe', '.cmd', '.bat', ''] : ['']).some((ext) =>
        fs.existsSync(join(dir, n + ext))
      )
    )
  })
}
export function initialize() {
  if (!portable) {
    if (root !== resolve(__dirname, '../../../data')) {
      throw new Error('Use Director start.sh')
    }
    return
  }
  if (!isAbsolute(root) || foreign.test(root)) {
    throw new Error('Invalid Director data folder')
  }
  for (const key of Object.keys(env)) {
    if (
      /^(?:ORCA_|DIRECTOR_|NODE_OPTIONS$|NODE_PATH$|ELECTRON_RUN_AS_NODE$|ELECTRON_RENDERER_URL$|WSLENV$)/i.test(
        key
      ) &&
      key !== 'ORCA_BACKGROUND_LAUNCH'
    ) {
      delete env[key]
    }
  }
  env.PATH = pathEntries().join(delimiter)
  env.ORCA_MAP_ROOT = root
  fs.mkdirSync(join(root, 'director'), { recursive: true, mode: 0o700 })
}
let paths: string[] = []
function privateEnv(token?: string) {
  const clean: NodeJS.ProcessEnv = {}
  for (const [k, v] of Object.entries(env)) {
    if (
      !v ||
      /^(?:ORCA_|DIRECTOR_|APPDIR$|APPIMAGE$|OWD$|LD_LIBRARY_PATH$|PATH$|NODE_OPTIONS$|NODE_PATH$|WSLENV$|ELECTRON_)/i.test(
        k
      ) ||
      foreign.test(v)
    ) {
      continue
    }
    clean[k] = v
  }
  return {
    ...clean,
    PATH: [bin, ...paths].join(delimiter),
    DIRECTOR_CALLER: token,
    DIRECTOR_CLI: cli,
    DIRECTOR_SOCKET: socket
  }
}
type Target = { program: string; prefixArgs: readonly string[]; env?: NodeJS.ProcessEnv }
const targets = new Map<Program, Target>()
function find(agent: Program) {
  for (const dir of paths) {
    for (const ext of windows ? ['.exe', '.cmd'] : ['']) {
      const file = join(dir, agent + ext)
      try {
        if (!fs.statSync(file).isFile() || foreign.test(fs.realpathSync(file))) {
          continue
        }
        fs.accessSync(file, fs.constants.X_OK)
        if (ext === '.cmd') {
          const shim = resolveWindowsCmdShim(file, privateEnv())
          if (
            !shim ||
            [shim.program, ...shim.prefixArgs].some((p) => foreign.test(fs.realpathSync(p)))
          ) {
            continue
          }
          return shim
        }
        return { program: file, prefixArgs: [] }
      } catch {
        continue
      }
    }
  }
  return undefined
}
const guest = (folder: string) => windows && folder.startsWith('/')
let mapped: { folder?: string; data?: string; home?: string } = {}
export function internalFolder(folder: string) {
  return (
    !!folder &&
    (relative(join(root, 'workspace'), folder) === '' ||
      /(?:^|[\\/])director(?: dev|-dev)?(?:-appimage)?[\\/]data[\\/]workspace[\\/]*$/i.test(folder))
  )
}
export const guestHome = () => mapped.home
function ubuntu(folder: string, args: string[], token?: string) {
  const guestFolder = linuxFolder(folder)
  return {
    program: join(env.SystemRoot!, 'System32/wsl.exe'),
    args: buildWslExecArgs('Ubuntu', [
      '/bin/sh',
      '-c',
      'exec "$DIRECTOR_GUEST" "$@"',
      'director',
      '--host',
      args[0],
      'guest',
      ...args.slice(1)
    ]),
    env: {
      ...privateEnv(token),
      DIRECTOR_WINDOWS: cli,
      DIRECTOR_GUEST: join(bin, 'ubuntu/director'),
      DIRECTOR_FOLDER: guestFolder ?? folder,
      DIRECTOR_DATA: root,
      WSLENV: `DIRECTOR_WINDOWS/up:DIRECTOR_GUEST/up:DIRECTOR_FOLDER/${guestFolder ? 'u' : 'up'}:DIRECTOR_DATA/up:DIRECTOR_SOCKET:DIRECTOR_CALLER`
    }
  }
}
export async function discover(view: View, wsl = false) {
  const names = ['claude', 'codex'] as const
  paths = pathEntries()
  const folder = view.folder || root
  if (windows && wsl) {
    const r = await runProcess({
      ...ubuntu(folder, ['probe', 'discover']),
      timeoutMs: 15000
    }).catch(() => null)
    if (r?.code !== 0) {
      throw new Error('Check that Ubuntu can access your Windows drive.')
    }
    const data = JSON.parse(r.stdout)
    if (data.missing) {
      throw new Error('Choose an existing folder inside Ubuntu.')
    }
    if (view.folder) {
      view.folder = data.folder
    }
    if (!data.folder?.startsWith('/') || !data.data?.startsWith('/')) {
      throw new Error('Choose a folder accessible from Ubuntu.')
    }
    mapped = data
    view.available = names.filter((n) => data[n])
  } else {
    targets.clear()
    for (const name of names) {
      const target = find(name)
      if (!target) {
        continue
      }
      if (!portable) {
        const link = join(root, 'programs', name)
        if (!fs.existsSync(link)) {
          fs.symlinkSync(join(bin, 'agent'), link)
        }
        env[`ORCA_MAP_${name.toUpperCase()}`] = target.program
        env.ORCA_MAP_TERMINAL_PATH = paths.join(delimiter)
      }
      targets.set(name, target)
    }
    view.available = names.filter((n) => targets.has(n))
  }
  view.wsl = windows && wsl
  view.windows = windows
  return view
}
export function providerPath(folder: string, file?: string) {
  if (!guest(folder)) {
    return file ?? folder
  }
  return file ? `${mapped.data}/${relative(root, file).split(sep).join('/')}` : folder
}
export function roleText(role: string, folder = '') {
  return windows && !guest(folder)
    ? role.replaceAll('"$DIRECTOR_CLI" orchestration', 'director orchestration')
    : role
}
export function probe(token: string, folder: string) {
  if (guest(folder)) {
    return ubuntu(folder, ['probe', 'ping'], token)
  }
  return {
    program: cli,
    args: ['ping'],
    env: portable ? privateEnv(token) : { ...env, DIRECTOR_CALLER: token }
  }
}
export function launchProgram(
  folder: string,
  agent: Program,
  args: readonly string[],
  mode: 'session' | 'list' | 'pty' | 'auth' | 'interactive',
  token?: string
) {
  if (internalFolder(folder)) {
    throw new Error('Choose a project folder outside Director.')
  }
  if (!portable) {
    return launchStaged(folder, agent, args, mode, token)
  }
  if (guest(folder)) {
    return spawnProcess({ ...ubuntu(folder, [mode, agent, ...args], token), stdio: 'pipe' })
  }
  const target = targets.get(agent)
  if (!target) {
    throw new Error('Check your programs again.')
  }
  return spawnProcess({
    program: cli,
    args: ['--host', mode, target.program, ...target.prefixArgs, ...args],
    cwd: folder,
    env: { ...(target.env ?? privateEnv()), DIRECTOR_CALLER: token, TERM: 'xterm-256color' },
    stdio: 'pipe'
  })
}
export function stopProgram(child: ReturnType<typeof launchProgram>) {
  if (portable && !child.stdin.writableEnded) {
    child.stdin.end()
    const timer = setTimeout(() => child.kill(), 3400)
    timer.unref()
    child.once('exit', () => clearTimeout(timer))
  } else {
    child.kill()
  }
}
export function shellEnvironment() {
  return { base: privateEnv(), path: paths.join(delimiter), bin, foreign, guest, ubuntu }
}
