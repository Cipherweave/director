import { execFileSync, spawn, type ChildProcessWithoutNullStreams } from 'node:child_process'
import { chmodSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

// runtime.ts reads its folders when it loads.
vi.hoisted(() => {
  process.env.DIRECTOR_MAP_ROOT = '/tmp/director-guest-exec-test/data'
  process.env.SystemRoot ??= '/windows'
  process.env.DIRECTOR_MAP_TERMINAL_HOME ??= '/tmp/director-guest-exec-test'
})
import {
  WSL_COMMAND_LOOP_ARGV0,
  WSL_COMMAND_LOOP_SCRIPT
} from '../main/wsl/execution/wsl-command-loop'
import { createGuestRunner, type GuestRunner, type GuestRunnerOptions } from './guest-exec'
import { ubuntuGitArgv, ubuntuGitCommand } from './git-run'
import { bin } from './runtime'
import { runUbuntu, ubuntuCommand, GUEST_PATHS_FAILED } from './ubuntu-calls'

// The loop script is plain sh: here it runs in this Linux in place of `wsl.exe --exec sh -c`.
let spawned: ChildProcessWithoutNullStreams[] = []
let runners: GuestRunner[] = []
// This test may itself run under Director: its own caller token is not the shell's.
const loopEnv: NodeJS.ProcessEnv = { ...process.env, DIRECTOR_CALLER: undefined }
function runner(more: Partial<GuestRunnerOptions> = {}, script = WSL_COMMAND_LOOP_SCRIPT) {
  const made = createGuestRunner({
    spawnLoop: (marker) => {
      const child = spawn('sh', ['-c', script, WSL_COMMAND_LOOP_ARGV0, marker], {
        env: loopEnv
      })
      spawned.push(child)
      return child
    },
    log: () => undefined,
    ...more
  })
  runners.push(made)
  return made
}
const exited = (child: ChildProcessWithoutNullStreams) =>
  new Promise<void>((done) =>
    child.exitCode !== null || child.signalCode !== null ? done() : child.once('exit', () => done())
  )

beforeEach(() => {
  spawned = []
  runners = []
})
afterEach(async () => {
  for (const r of runners) {
    r.dispose()
  }
  await Promise.all(spawned.map(exited))
})

describe('one Ubuntu shell for many calls', () => {
  it('starts one process for N calls, not N', async () => {
    const shell = runner()
    const results = []
    for (let i = 0; i < 25; i++) {
      results.push(await shell.run(`printf '%s' ${i}`, { timeoutMs: 10_000 }))
    }
    expect(results.map((r) => r?.stdout)).toEqual(Array.from({ length: 25 }, (_, i) => `${i}`))
    expect(results.every((r) => r?.code === 0 && !r.timedOut)).toBe(true)
    expect(spawned).toHaveLength(1)
  })

  // Seen on Windows: each burst of a few git calls at once started three or four shells, and all of
  // them ended together 30 s later, so every burst paid wsl.exe starts again.
  it('a burst of short calls at once takes turns on one shell', async () => {
    const shell = runner()
    for (let round = 0; round < 3; round++) {
      const all = await Promise.all(
        Array.from({ length: 8 }, (_, i) => shell.run(`printf '%s' ${i}`, { timeoutMs: 10_000 }))
      )
      expect(all.map((r) => r?.stdout)).toEqual(Array.from({ length: 8 }, (_, i) => `${i}`))
    }
    expect(spawned).toHaveLength(1)
  })

  // This tests the Windows guest shell pool; Mac has no Ubuntu guest.
  it.skipIf(process.platform === 'darwin')(
    'after shells idle together, the last one stays for the next burst',
    async () => {
      const shell = runner({ growAfterMs: 20, idleMs: 100, lastIdleMs: 60_000 })
      const dir = mkdtempSync(join(tmpdir(), 'guest-idle-'))
      const gate = join(dir, 'release')
      // Prove the guest is ready, then keep work busy until the second shell actually starts.
      await shell.run('printf ready', { timeoutMs: 10_000 })
      const command = `while [ ! -f '${gate}' ]; do sleep 0.01; done`
      const calls = Promise.all([
        shell.run(command, { timeoutMs: 10_000 }),
        shell.run(command, { timeoutMs: 10_000 })
      ])
      try {
        await vi.waitFor(() => expect(spawned).toHaveLength(2), { timeout: 5000 })
        writeFileSync(gate, '')
        await calls
        await vi.waitFor(
          () =>
            expect(
              spawned.filter((c) => c.exitCode === null && c.signalCode === null)
            ).toHaveLength(1),
          { timeout: 5000 }
        )
        expect((await shell.run('echo again', { timeoutMs: 10_000 }))?.stdout).toBe('again\n')
        expect(spawned).toHaveLength(2)
      } finally {
        writeFileSync(gate, '')
        await calls
        rmSync(dir, { recursive: true, force: true })
      }
    }
  )

  // The Windows wsl.exe itself, from this Ubuntu: DIRECTOR_REAL_WSL_TEST=1 to run it.
  it.skipIf(!process.env.DIRECTOR_REAL_WSL_TEST)(
    'real wsl.exe: one shell for bursts',
    async () => {
      let n = 0
      const shell = createGuestRunner({
        log: () => undefined,
        spawnLoop: (marker) => {
          n++
          const child = spawn('/mnt/c/Windows/System32/wsl.exe', [
            '-d',
            'Ubuntu',
            '--exec',
            'sh',
            '-c',
            WSL_COMMAND_LOOP_SCRIPT,
            WSL_COMMAND_LOOP_ARGV0,
            marker
          ])
          spawned.push(child)
          return child
        }
      })
      runners.push(shell)
      for (let round = 0; round < 3; round++) {
        const all = await Promise.all(
          Array.from({ length: 6 }, () => shell.run('git --version', { timeoutMs: 20_000 }))
        )
        expect(all.every((r) => r?.code === 0 && r.stdout.startsWith('git version'))).toBe(true)
      }
      expect(n).toBe(1)
    },
    60_000
  )

  it('keeps exit code, error text and bytes', async () => {
    const shell = runner()
    const r = await shell.run(`printf 'a\\0b\\n'; echo oops >&2; exit 3`, { timeoutMs: 10_000 })
    expect(r).toMatchObject({ code: 3, stdout: 'a\0b\n', stderr: 'oops\n', timedOut: false })
    expect(spawned).toHaveLength(1)
  })

  it('calls at once share a few shells and none starts its own', async () => {
    const shell = runner({ maxLoops: 3 })
    const all = await Promise.all(
      Array.from({ length: 12 }, (_, i) =>
        shell.run(`sleep 0.1; printf '%s' ${i}`, { timeoutMs: 10_000 })
      )
    )
    expect(all.map((r) => r?.stdout)).toEqual(Array.from({ length: 12 }, (_, i) => `${i}`))
    expect(spawned.length).toBeLessThanOrEqual(3)
  })

  it('a call past its time ends its shell; the next call gets a new one', async () => {
    const shell = runner()
    const slow = await shell.run('sleep 2', { timeoutMs: 200 })
    expect(slow).toMatchObject({ code: null, timedOut: true })
    const next = await shell.run('echo ok', { timeoutMs: 10_000 })
    expect(next).toMatchObject({ code: 0, stdout: 'ok\n' })
    expect(spawned).toHaveLength(2)
  })

  it('a shell that ended by itself is replaced at the next call', async () => {
    const shell = runner()
    expect((await shell.run('true', { timeoutMs: 10_000 }))?.code).toBe(0)
    spawned[0].kill()
    await exited(spawned[0])
    expect(await shell.run('echo again', { timeoutMs: 10_000 })).toMatchObject({
      code: 0,
      stdout: 'again\n'
    })
    expect(spawned).toHaveLength(2)
  })

  it('output past the cap ends the shell while it reads, holding none of it', async () => {
    const shell = runner()
    // 20 MB of output against a 1 kB cap: the shell is ended long before all of it came.
    const r = await shell.run('head -c 20000000 /dev/zero', {
      timeoutMs: 20_000,
      maxOutputBytes: 1000
    })
    expect(r).toMatchObject({ code: null, stdout: '', outputTruncated: true, timedOut: false })
    // An idle loop never exits by itself: this one was ended at the cap.
    await exited(spawned[0])
    expect(spawned[0].exitCode ?? spawned[0].signalCode).not.toBeNull()
    expect(await shell.run('echo next', { timeoutMs: 10_000 })).toMatchObject({
      code: 0,
      stdout: 'next\n'
    })
    expect(spawned).toHaveLength(2)
  })

  it('too much output is a cut answer', async () => {
    const shell = runner()
    const r = await shell.run('head -c 100 /dev/zero', { timeoutMs: 10_000, maxOutputBytes: 10 })
    expect(r?.outputTruncated).toBe(true)
  })

  it('a guest without the tools leaves every call on its own wsl.exe, said once', async () => {
    const log = vi.fn()
    const shell = runner({ log }, 'exit 98')
    expect(await shell.run('true', { timeoutMs: 10_000 })).toBeNull()
    expect(await shell.run('true', { timeoutMs: 10_000 })).toBeNull()
    expect(spawned).toHaveLength(1)
    expect(log).toHaveBeenCalledTimes(1)
  })

  it('a shell that does not answer in time: direct calls, then a new try later', async () => {
    let at = 0
    const shell = runner({ readyTimeoutMs: 200, retryMs: 1000, now: () => at }, 'exec sleep 30')
    expect(await shell.run('true', { timeoutMs: 10_000 })).toBeNull()
    expect(await shell.run('true', { timeoutMs: 10_000 })).toBeNull()
    expect(spawned).toHaveLength(1)
    at = 2000
    expect(await shell.run('true', { timeoutMs: 10_000 })).toBeNull()
    expect(spawned).toHaveLength(2)
  })
})

describe('what runs in the shell', () => {
  let dir: string
  beforeEach(() => {
    dir = realpathSync(mkdtempSync(join(tmpdir(), 'guest git ')))
  })
  afterEach(() => rmSync(dir, { recursive: true, force: true }))

  it('git gives the same answers as its own process, one shell for all', async () => {
    const repo = join(dir, "it's here")
    mkdirSync(repo)
    const g = (...a: string[]) =>
      execFileSync('git', ['-C', repo, '-c', 'user.name=t', '-c', 'user.email=t@t', ...a])
    g('init', '-q', '-b', 'main')
    writeFileSync(join(repo, 'ä b.txt'), 'x')
    g('add', '.')
    g('commit', '-qm', 'one')
    // A hook's leftover in the shell's own environment is dropped, as for the direct run.
    loopEnv.GIT_DIR = join(dir, 'nowhere')
    try {
      const shell = runner()
      const asks = [
        ['rev-parse', '--show-toplevel'],
        ['rev-parse', '--verify', '-q', 'HEAD^{commit}'],
        ['ls-files', '-s', '-z'],
        ['status', '--porcelain=v1', '-z'],
        ['log', '--format=%s']
      ]
      for (const ask of asks) {
        const via = await shell.run(ubuntuGitCommand(repo, ask), { timeoutMs: 10_000 })
        const [program, ...args] = ubuntuGitArgv(repo, ask)
        const direct = execFileSync(program, args, { env: process.env }).toString()
        expect(via?.code).toBe(0)
        expect(via?.stdout).toBe(direct)
      }
      expect(spawned).toHaveLength(1)
    } finally {
      delete loopEnv.GIT_DIR
    }
  })

  it('the helper call carries the same arguments and variables as its own wsl.exe', async () => {
    // Stand-ins: wslpath that keeps the path, and a helper that prints what it got.
    const tools = join(dir, 'tools')
    mkdirSync(tools)
    const mapped = join(dir, 'mnt')
    writeFileSync(join(tools, 'wslpath'), `#!/bin/sh\nprintf '${mapped}%s' "$2"\n`)
    chmodSync(join(tools, 'wslpath'), 0o755)
    const helper = join(mapped, bin, 'ubuntu/director')
    mkdirSync(join(helper, '..'), { recursive: true })
    writeFileSync(
      helper,
      '#!/bin/sh\nprintf "%s|" "$0" "$@"; env | grep -E "^(DIRECTOR_|WSLENV=)" | sort\n'
    )
    chmodSync(helper, 0o755)
    loopEnv.PATH = `${tools}:${process.env.PATH}`
    try {
      const shell = runner()
      const command = ubuntuCommand('/home/me/it is', ['probe', 'discover'])!
      const r = await shell.run(command, { timeoutMs: 10_000 })
      expect(r?.code).toBe(0)
      const [argv, env] = [r!.stdout.split('|').slice(0, -1), r!.stdout.split('|').at(-1)!]
      expect(argv).toEqual([helper, '--host', 'probe', 'guest', 'discover'])
      expect(env).toContain('DIRECTOR_FOLDER=/home/me/it is\n')
      expect(env).not.toContain('DIRECTOR_CALLER')
      expect(env).toContain(`DIRECTOR_DATA=${mapped}${process.env.DIRECTOR_MAP_ROOT}\n`)
      expect(env).toContain(`DIRECTOR_GUEST=${helper}\n`)
      expect(env).toMatch(/^DIRECTOR_WINDOWS=.*\/director$/m)
      expect(env).toMatch(/^DIRECTOR_SOCKET=.+$/m)
      // A Windows folder has no Ubuntu path to set: that call stays on its own wsl.exe.
      expect(ubuntuCommand('C:\\Users\\me', ['probe', 'discover'])).toBeUndefined()
    } finally {
      loopEnv.PATH = process.env.PATH
    }
  })

  it('a call with a caller token never goes into the shell, where its text is an argument', async () => {
    const run = vi.fn(async () => null)
    const direct = vi.fn(async () => ({ code: 0, stdout: 'r', stderr: '', timedOut: false }))
    const shell = { run, dispose: () => undefined }
    const r = await runUbuntu('/home/me', ['probe', 'ping'], 1000, 'secret-token', shell, direct)
    expect(r.stdout).toBe('r')
    expect(run).not.toHaveBeenCalled()
    expect(direct).toHaveBeenCalledTimes(1)
    // It reaches Ubuntu through the wsl.exe environment (WSLENV), not its command line.
    const spec = (
      direct.mock.calls[0] as unknown as [{ args: string[]; env: Record<string, string> }]
    )[0]
    expect(spec.args.join(' ')).not.toContain('secret-token')
    expect(spec.env.DIRECTOR_CALLER).toBe('secret-token')
    expect(ubuntuCommand('/home/me', ['probe', 'ping'])).not.toContain('DIRECTOR_CALLER')
  })

  it('a guest whose wslpath fails: the helper call goes the old way', async () => {
    const tools = join(dir, 'tools')
    mkdirSync(tools)
    writeFileSync(join(tools, 'wslpath'), '#!/bin/sh\nexit 1\n')
    chmodSync(join(tools, 'wslpath'), 0o755)
    loopEnv.PATH = `${tools}:${process.env.PATH}`
    const shell = runner()
    try {
      const command = ubuntuCommand('/home/me', ['probe', 'discover'])!
      const r = await shell.run(command, { timeoutMs: 10_000 })
      expect(r?.code).toBe(GUEST_PATHS_FAILED)
      const direct = vi.fn(async () => ({ code: 0, stdout: 'r', stderr: '', timedOut: false }))
      const fake = { run: async () => r, dispose: () => undefined }
      expect(
        await runUbuntu('/home/me', ['probe', 'discover'], 1000, undefined, fake, direct)
      ).toMatchObject({ code: 0, stdout: 'r' })
      expect(direct).toHaveBeenCalledTimes(1)
      // The shell answered: no wsl.exe.
      const ok = {
        run: async () => ({
          code: 0,
          stdout: 'shell',
          stderr: '',
          timedOut: false,
          outputTruncated: false
        }),
        dispose: () => undefined
      }
      expect(
        (await runUbuntu('/home/me', ['probe', 'discover'], 1000, undefined, ok, direct)).stdout
      ).toBe('shell')
      expect(direct).toHaveBeenCalledTimes(1)
    } finally {
      loopEnv.PATH = process.env.PATH
    }
  })
})
