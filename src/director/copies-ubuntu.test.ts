// On Windows, git in an Ubuntu folder runs in the one open Ubuntu shell: N calls, one process.
import { execFileSync, spawn } from 'node:child_process'
import { chmodSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, expect, it, vi } from 'vitest'
import type * as ProcessHost from '@orca/process-host'
import type * as UbuntuCalls from './ubuntu-calls'

const count = vi.hoisted(() => ({ loops: 0, direct: 0 }))
vi.hoisted(() => {
  process.env.ORCA_MAP_ROOT ??= '/tmp/director-copies-ubuntu-test/data'
  process.env.ORCA_MAP_TERMINAL_HOME ??= '/tmp/director-copies-ubuntu-test'
})
vi.mock('@orca/process-host', async (actual) => {
  const real = await actual<typeof ProcessHost>()
  return {
    ...real,
    runProcess: (...args: Parameters<typeof real.runProcess>) => {
      count.direct++
      return real.runProcess(...args)
    }
  }
})
vi.mock('./ubuntu-calls', async (actual) => {
  const real = await actual<typeof UbuntuCalls>()
  const { createGuestRunner } = await import('./guest-exec')
  const loop = await import('../main/wsl/execution/wsl-command-loop')
  // The loop script is plain sh: here it stands in for `wsl.exe -d Ubuntu --exec sh -c`.
  const runner = createGuestRunner({
    spawnLoop: (marker) => {
      count.loops++
      return spawn('sh', ['-c', loop.WSL_COMMAND_LOOP_SCRIPT, loop.WSL_COMMAND_LOOP_ARGV0, marker])
    },
    log: () => undefined
  })
  return { ...real, guestRunner: () => runner, disposeGuestRunners: () => runner.dispose() }
})
import { git, project } from './copies'
import { innerGitInUbuntu } from './git-run'
import { disposeGuestRunners } from './ubuntu-calls'

let dir = ''
const platform = process.platform
beforeAll(() => {
  dir = realpathSync(mkdtempSync(join(tmpdir(), 'copies-ubuntu-')))
  const g = (...a: string[]) =>
    execFileSync('git', ['-C', dir, '-c', 'user.name=t', '-c', 'user.email=t@t', ...a])
  g('init', '-q', '-b', 'main')
  writeFileSync(join(dir, 'a.txt'), '1')
  g('add', '.')
  g('commit', '-qm', 'one')
  Object.defineProperty(process, 'platform', { value: 'win32' })
})
afterAll(() => {
  Object.defineProperty(process, 'platform', { value: platform })
  disposeGuestRunners()
  rmSync(dir, { recursive: true, force: true })
})

it('20 git calls and a project look start one process, and no wsl.exe of their own', async () => {
  for (let i = 0; i < 20; i++) {
    const r = await git(dir, 'rev-parse', '--show-toplevel')
    expect(r).toEqual({ code: 0, out: `${dir}\n`, error: '' })
  }
  expect(await project(dir)).toMatchObject({ copies: true, top: dir, sub: '' })
  expect((await git(dir, 'cat-file', '-e', 'HEAD:nothing')).code).not.toBe(0)
  expect(count).toEqual({ loops: 1, direct: 0 })
})

it('a repository inside is found by one search in Ubuntu, and a doubt is no "no"', async () => {
  const at = join(dir, "it's here")
  const deep = join(at, 'a/b c/d')
  mkdirSync(deep, { recursive: true })
  mkdirSync(join(at, '.git/x/.git'), { recursive: true })
  expect(await innerGitInUbuntu(at)).toBe(false)
  chmodSync(join(at, 'a'), 0)
  expect(await innerGitInUbuntu(at)).toBe(undefined)
  chmodSync(join(at, 'a'), 0o755)
  writeFileSync(join(deep, '.git'), 'gitdir: elsewhere')
  expect(await innerGitInUbuntu(at)).toBe(true)
  expect(await innerGitInUbuntu(join(dir, 'gone'))).toBe(undefined)
  expect(await innerGitInUbuntu('C:/work')).toBe(null)
  expect(count).toEqual({ loops: 1, direct: 0 })
})
