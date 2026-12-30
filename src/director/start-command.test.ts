// How the app starts Claude and Codex, spelled out. A change here is a change of how the AI runs:
// no flag, setting, signal or environment name changes without the person's own yes.
import { readdirSync, readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import type { Chat } from './shared'

vi.hoisted(() => {
  process.env.SystemRoot ??= '/win'
})
vi.mock('./message-display', async (load) => ({
  ...(await load<object>()),
  showsMessages: () => true
}))
vi.mock('./signals', async (load) => ({
  ...(await load<object>()),
  claudeContextEnabled: () => false
}))
const { options } = await import('./program-options')
const { sessionArgs } = await import('./session-hooks')
const { codexThreadPermissions } = await import('./codex-review')
const { shellEnvironment } = await import('./runtime')
const { macFolders } = await import('./mac-path')

const RUN = 'director --director-hook'
const SIGNALS = [
  'SessionStart',
  'SubagentStart',
  'SubagentStop',
  'UserPromptSubmit',
  'PreToolUse',
  'PostToolUse',
  'PostToolUseFailure',
  'PermissionRequest',
  'Stop'
]
const hook = [{ hooks: [{ type: 'command', command: RUN, async: true }] }]
const settings = (names: string[], extra: object = {}) =>
  JSON.stringify({
    hooks: { ...Object.fromEntries(names.map((k) => [k, hook])), ...extra }
  })
const codexHooks = (names: string[]) =>
  names.flatMap((k) => ['-c', `hooks.${k}=[{hooks=[{type="command",command="${RUN}"}]}]`])
// Beside the data folder, which is the one of this test run.
const HOST = resolve(process.env.DIRECTOR_MAP_ROOT!, '../bin/shell-host')
const TOOL = [
  '--mcp-config',
  JSON.stringify({
    mcpServers: { director_session: { command: HOST, args: ['--director-mcp'] } }
  }),
  '--allowedTools',
  'mcp__director_session__orchestration'
]
const CODEX_TOOL = [
  '-c',
  `mcp_servers.director_session={command="${HOST}",args=["--director-mcp"],env_vars=["DIRECTOR_CALLER","DIRECTOR_SOCKET","DIRECTOR_WINDOWS","DIRECTOR_RELAY","WSLENV"],enabled_tools=["orchestration"],tools={orchestration={approval_mode="approve"}}}`
]

// Director, manager, helper.
const ROLES = [0, 1, 2]
const chat = (agent: Chat['agent'], depth: number, set?: boolean) =>
  ({ agent, depth, name: 'Price  check', ...(set ? { model: 'm', effort: 'low' } : {}) }) as Chat

// The one others write to, also after a resume.
const NAME = ['--name', 'Price check']

describe.each(ROLES)('in a terminal, depth %i', (depth) => {
  it.each([undefined, 'saved'])('Claude (resumed: %s)', (resume) => {
    const tail = [
      '--settings',
      settings([...SIGNALS, 'StopFailure', 'Notification'], {
        MessageDisplay: [{ hooks: [{ type: 'command', command: `${RUN} display`, async: true }] }]
      })
    ]
    const id = resume ? ['--resume', resume] : []
    const fresh = resume ? [] : ['--session-id', 'ID']
    expect(options(chat('claude', depth), 'ID', '/demo', resume)).toEqual([
      ...TOOL,
      ...NAME,
      ...id,
      ...fresh,
      ...tail
    ])
    expect(options(chat('claude', depth, true), 'ID', '/demo', resume, true)).toEqual([
      ...TOOL,
      '--model',
      'm',
      '--effort',
      'low',
      ...NAME,
      ...id,
      ...fresh,
      ...tail
    ])
  })
  it.each([undefined, 'saved'])('Codex (resumed: %s)', (resume) => {
    const rest = [
      ...(depth ? ['-c', 'check_for_update_on_startup=false'] : []),
      ...codexHooks(SIGNALS.filter((k) => k !== 'PostToolUseFailure')),
      ...CODEX_TOOL
    ]
    const first = resume ? ['resume', resume] : []
    expect(options(chat('codex', depth), 'ID', '/demo', resume)).toEqual([...first, ...rest])
    expect(options(chat('codex', depth, true), 'ID', '/demo', resume, false)).toEqual([
      ...first,
      '--model',
      'm',
      '-c',
      'model_reasoning_effort="low"',
      ...rest,
      '-c',
      'approvals_reviewer="user"'
    ])
  })
})

// Claude connects a chat it opens again by itself; only the new chat of a reload needs the flag.
it('starts with Remote Control only what replaces a chat that had it on', () => {
  const flag = '--remote-control'
  const had = { ...chat('claude', 0), phone: true } as Chat
  const on = { ...had, reloading: 'Checking the handover' } as Chat
  const args = options(on, 'ID', '/demo')
  expect(args.slice(args.indexOf(flag), args.indexOf(flag) + 3)).toEqual([
    flag,
    'Price check',
    '--session-id'
  ])
  expect(options(on, 'ID', '/demo', 'saved')).not.toContain(flag)
  expect(options(chat('claude', 0), 'ID', '/demo')).not.toContain(flag)
  expect(options({ ...on, agent: 'codex' }, 'ID', '/demo')).not.toContain(flag)
  // Any other new start: nobody switched it on there.
  expect(options(had, 'ID', '/demo')).not.toContain(flag)
})

describe('on the app interface (Real terminal off)', () => {
  const names = [
    'SessionStart',
    'UserPromptSubmit',
    'PreToolUse',
    'PostToolUse',
    'PostToolUseFailure',
    'SubagentStart',
    'SubagentStop',
    'Stop'
  ]
  const flags = [
    '--verbose',
    '--include-partial-messages',
    '--input-format',
    'stream-json',
    '--output-format',
    'stream-json',
    '--permission-prompt-tool',
    'stdio'
  ]
  it.each([undefined, 'saved'])('Claude and Codex (resumed: %s)', (resume) => {
    for (const depth of ROLES) {
      expect(sessionArgs(chat('claude', depth), '/demo', resume, true)).toEqual([
        '-p',
        '--settings',
        settings(names),
        ...(resume ? ['--resume', resume] : []),
        ...flags
      ])
      expect(sessionArgs(chat('codex', depth), '/demo', resume, true)).toEqual([
        'app-server',
        '--listen',
        'stdio://',
        ...codexHooks(names.filter((k) => k !== 'PostToolUseFailure'))
      ])
    }
    expect(codexThreadPermissions()).toEqual({
      approvalPolicy: 'on-request',
      sandbox: 'workspace-write'
    })
  })
})

describe('environment names', () => {
  it('the app adds these, for every agent', () => {
    const shell = shellEnvironment()
    expect(Object.keys(shell.base).filter((k) => k.startsWith('DIRECTOR_'))).toEqual([
      'DIRECTOR_CALLER',
      'DIRECTOR_CLI',
      'DIRECTOR_SOCKET'
    ])
    const ubuntu = shell.ubuntu('/home/x', ['interactive', 'claude'], 'token')
    expect(Object.keys(ubuntu.env).filter((k) => /^(DIRECTOR_|WSLENV)/.test(k))).toEqual([
      'DIRECTOR_CALLER',
      'DIRECTOR_CLI',
      'DIRECTOR_SOCKET',
      'DIRECTOR_WINDOWS',
      'DIRECTOR_GUEST',
      'DIRECTOR_FOLDER',
      'DIRECTOR_DATA',
      'DIRECTOR_HOOK_RELAY',
      'WSLENV'
    ])
    expect(ubuntu.args.slice(-5)).toEqual(['director', '--host', 'interactive', 'guest', 'claude'])
  })
  it('the helper program sets and removes these', () => {
    const host = join(__dirname, '../../config/agent-map/host')
    const found = readdirSync(host)
      .filter((f) => f.endsWith('.go') && !f.endsWith('_test.go'))
      .flatMap((f) =>
        [...readFileSync(join(host, f), 'utf8').matchAll(/os\.(Setenv|Unsetenv)\(([^,)]+)/g)].map(
          (m) => `${f} ${m[1]} ${m[2]}`
        )
      )
    expect(found.sort()).toEqual([
      'guest_paths_linux.go Setenv "COLORTERM"',
      'guest_paths_linux.go Setenv "DIRECTOR_CLI"',
      'guest_paths_linux.go Setenv "PATH"',
      'guest_paths_linux.go Setenv "PATH"',
      'guest_paths_linux.go Setenv "PATH"',
      'guest_paths_linux.go Setenv "TERM"',
      'guest_paths_linux.go Setenv "WSLENV"',
      'guest_paths_linux.go Unsetenv "WSLENV"',
      'guest_paths_linux.go Unsetenv k',
      'guest_paths_linux.go Unsetenv key',
      'heavy.go Setenv turnMark',
      // Mac: Director's own queue marker, only cleared.
      'heavy_darwin.go Unsetenv ownerMark',
      'host_windows.go Unsetenv "DIRECTOR_NATIVE_CHECK"',
      'relay_linux.go Setenv "DIRECTOR_RELAY"',
      'relay_linux.go Unsetenv "DIRECTOR_HOOK_RELAY"',
      'relay_linux.go Unsetenv "DIRECTOR_RELAY"'
    ])
  })
  it('the program is started with these names besides', () => {
    const source = readFileSync(join(__dirname, 'runtime.ts'), 'utf8')
    const launch = source.slice(source.indexOf('export function launchProgram'))
    const names = [
      ...launch
        .slice(launch.indexOf('program: cli,'), launch.indexOf('export function closeTerminal'))
        .matchAll(/^\s+([A-Z_]{4,})\b/gm)
    ]
    expect(names.map((m) => m[1])).toEqual([
      'DIRECTOR_CALLER',
      'DIRECTOR_DATA',
      'TERM',
      'DIRECTOR_NATIVE_CHECK'
    ])
  })
  it('a shared Codex server is never used', () => {
    const alone = join(__dirname, '../../config/agent-map/host/alone.go')
    expect(readFileSync(alone, 'utf8').match(/"--[a-z-]+"/g)).toEqual([
      '"--help"',
      '"--no-daemon"',
      '"--no-daemon"'
    ])
  })
})

// Everything a Mac does differently to the surroundings of Claude and Codex. It grows only here,
// in sight. Windows and Linux start as above.
describe('the Mac part', () => {
  const source = (file: string) => readFileSync(join(__dirname, file), 'utf8')
  it('PATH and LANG are all that differ', () => {
    const lines = source('runtime.ts')
      .split('\n')
      .map((line) => line.trim())
      .filter((line) => !/^\/[/*]/.test(line))
      .filter((line) => /\b(?:mac|told|darwin|macPath|macFolders|LANG|LC_ALL)\b/.test(line))
    expect(lines).toEqual([
      "import { macFolders, macPath } from './mac-path'",
      "export const mac = process.platform === 'darwin'",
      '? dataRoot({ windows, mac, env, argv: process.argv, home: terminalHome, product, slug })',
      'let told: string[] = []',
      '...(mac ? macFolders(terminalHome) : []),',
      "return [...new Set([...told, ...(original ?? '').split(delimiter), ...extra])].filter((dir) => {",
      'if (mac && !env.LC_ALL) {',
      "env.LANG ||= 'en_US.UTF-8'",
      'if (mac && portable) {',
      'told = await macPath()',
      'view.mac = mac'
    ])
  })
  it('the folders added to PATH', () => {
    expect(macFolders('/h').map((dir) => dir.replaceAll('\\', '/'))).toEqual([
      '/h/.claude/local',
      '/h/.bun/bin',
      '/h/.volta/bin',
      '/h/Library/pnpm',
      '/opt/homebrew/bin',
      '/opt/homebrew/sbin'
    ])
  })
  it('the rest of PATH comes from the own login shell', () => {
    expect(source('mac-path.ts')).toContain(
      "args: ['-ilc', `echo; printf ${MARK}; /usr/bin/printenv PATH`]"
    )
  })
  it.each([
    'program-options.ts',
    'session-hooks.ts',
    'session-launch.ts',
    'sessions.ts',
    'handover.ts',
    'codex-review.ts'
  ])('%s knows no Mac', (file) => {
    expect(source(file)).not.toMatch(/\bmac\b|darwin/)
  })
})

it('adds the waited checklist and Stop hooks to Claude managers in both launch modes', () => {
  const expected = {
    hooks: [{ type: 'command', command: `${RUN} rows`, timeout: 1 }]
  }
  for (const kept of [true, false]) {
    const node = { ...chat('claude', 1), id: 'manager', parent: 'director', kept }
    for (const args of [
      options(node, 'ID', '/demo'),
      sessionArgs(node, '/demo', undefined, true)
    ]) {
      const { hooks } = JSON.parse(args[args.indexOf('--settings') + 1])
      for (const event of ['UserPromptSubmit', 'PostToolUse']) {
        expect(hooks[event]).toEqual(kept ? [...hook, expected] : hook)
      }
      expect(hooks.Stop).toEqual(
        kept
          ? [...hook, { hooks: [{ type: 'command', command: `${RUN} finish`, timeout: 12 }] }]
          : hook
      )
    }
  }
})
