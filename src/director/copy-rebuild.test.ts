import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { removeCopy, unsaved } from './copies'
import { notRebuildable } from './copy-rebuild'
import { oldCopy, put, testGit } from './copy-fixture'
import { dropCopy } from './worker-close'
import type * as Runtime from './runtime'
import type { Board, Chat } from './shared'

const data = vi.hoisted(() => ({ at: '' }))
vi.mock('./runtime', async (actual) => {
  const real = await actual<typeof Runtime>()
  return Object.defineProperty({ ...real }, 'root', { get: () => data.at })
})
let dir: string
let repo: string
let made: ReturnType<typeof oldCopy>
const g = (folder: string, ...args: string[]) => testGit(dir, folder, ...args)
const IGNORED = [
  'node_modules',
  '__pycache__/',
  '.vite/',
  '.turbo',
  '.pytest_cache',
  '.eslintcache',
  '*.tsbuildinfo',
  'dist/',
  '.cache/evidence/',
  '.cache/typecheck/',
  '.env',
  '*.csv'
]
const TYPES = '{"version":"5.9.3","fileNames":["./a.ts"],"fileInfos":["x"]}'
const LINT = '[["1"],{"key":"2","value":"3"},"/a.js",{"results":"5","hashOfConfig":"6"}]'
const mine = (name: string, text?: string) => put(made.folder, name, text)
const chat = () =>
  ({
    id: 'a',
    name: 'Ana',
    archived: true,
    folder: made.folder,
    task: { state: 'handed in', at: 0, copy: made.copy }
  }) as Chat
const goes = async () => {
  const n = chat()
  const boards = () => [{ run: 'open', nodes: [n] }] as unknown as Board[]
  expect(await removeCopy(boards, n)).toEqual({ removed: true, why: [] })
  expect(existsSync(made.folder)).toBe(false)
}
const stays = async (why: string) => {
  expect((await unsaved(made.copy)).join('; ')).toContain(`1 ignored by git: ${why}`)
}
beforeEach(() => {
  dir = realpathSync(mkdtempSync(join(tmpdir(), 'rebuild with space ')))
  process.env.GIT_CEILING_DIRECTORIES = dir
  repo = join(dir, 'my project')
  data.at = join(dir, 'data')
  mkdirSync(data.at)
  mkdirSync(repo)
  g(repo, 'init', '-qb', 'main')
  put(repo, '.gitignore', `${IGNORED.join('\n')}\n`)
  put(repo, 'package-lock.json', '{"lockfileVersion":3}\n')
  put(repo, 'pkg/src/a.py')
  g(repo, 'add', '-A')
  g(repo, 'commit', '-qm', 'one')
  made = oldCopy(dir, repo, join(dir, 'kept copies'), 'ana-12345678')
})
afterEach(() => {
  delete process.env.GIT_CEILING_DIRECTORIES
  rmSync(dir, { recursive: true, force: true })
})

describe.runIf(process.platform === 'linux')('what tools made', () => {
  it('goes, also with a link named node_modules, whose target stays', async () => {
    mine('pkg/src/__pycache__/a.cpython-312.pyc')
    mine('pkg/src/__pycache__/a.cpython-312.opt-1.pyc')
    mine('pkg/src/__pycache__/a.cpython-312-pytest-8.3.4.pyc')
    mine('.pytest_cache/.gitignore', '*\n')
    mine('.pytest_cache/README.md')
    mine('.pytest_cache/CACHEDIR.TAG')
    mine('.pytest_cache/v/cache/lastfailed')
    mine('.pytest_cache/v/cache/nodeids')
    mine('.pytest_cache/v/cache/stepwise')
    mine('.vite/deps/_metadata.json')
    mine('.vite/deps/package.json')
    mine('.vite/deps/react.js')
    mine('.vite/deps/react.js.map')
    mine('.vite/deps_ssr/style.css')
    mine('.vite/vitest/CACHEDIR.TAG')
    mine('.vite/vitest/abc/results.json')
    mine('.eslintcache', LINT)
    mine('.cache/typecheck/tsrs/7.1.0-rc.4/tsconfig-5289632ef5d5.tsbuildinfo', TYPES)
    mine('.cache/typecheck/tsrs/7.1.0-rc.4/tsconfig.cli-75c107643e30.tsbuildinfo', TYPES)
    mine('pkg/tsconfig.tsbuildinfo', TYPES)
    mine('pkg/old.tsbuildinfo', '{"program":{"fileInfos":{}},"version":"4.0.2"}')
    put(dir, 'store/a/index.js')
    symlinkSync(join(dir, 'store'), join(made.folder, 'node_modules'))
    await goes()
    expect(existsSync(join(dir, 'store/a/index.js'))).toBe(true)
  })
  it.each([
    ['pkg/src/__pycache__/notes.txt'],
    ['pkg/src/__pycache__/more/a.cpython-312.pyc'],
    ['pkg/src/__pycache__/lost.cpython-312.pyc'],
    ['pkg/src/__pycache__/a.old.cpython-312.pyc'],
    ['gone/deep/__pycache__/b.cpython-312.pyc'],
    ['.vite/evidence/shot.png'],
    ['.vite/deps/mine.txt'],
    ['.vite/deps/more/mine.js'],
    ['.vite/vitest/evidence.png'],
    ['.pytest_cache/result.md'],
    ['.pytest_cache/v/notes.md'],
    ['.pytest_cache/v/cache/more/nodeids'],
    ['.turbo/cache/mine/work.md', '.turbo'],
    ['.turbo/runs/notes.md', '.turbo'],
    ['.turbo/turbo-build.log', '.turbo'],
    ['.eslintcache'],
    ['.eslintcache/mine.txt', '.eslintcache/'],
    ['notes.tsbuildinfo'],
    ['.cache/evidence/run.log', '.cache/evidence/'],
    ['.cache/typecheck/notes.md'],
    ['.cache/typecheck/tsrs/7.1.0/deep/notes.md'],
    ['.cache/typecheck/tsrs/7.1.0/mine.tsbuildinfo'],
    ['.cache/typecheck/tsrs/7.1.0/tsconfig-5289632ef5d5.tsbuildinfo'],
    ['node_modules/a/index.js', 'node_modules'],
    ['packages/x/node_modules/c/i.js', 'packages/x/node_modules'],
    ['node_modules'],
    ['dist/index.js', 'dist/'],
    ['.env'],
    ['gone/deep/result.csv']
  ])('something else keeps the copy: %s', async (name, said = name) => {
    mine('pkg/src/__pycache__/a.cpython-312.pyc')
    mine(name)
    await stays(said)
  })
  it.each([
    ['own words', '{"version":"1.0","notes":"three hours of work"}'],
    ['a list', '["results","hashOfConfig"]'],
    ['nothing', 'null']
  ])('a file only named as one of a tool keeps it: %s', async (_, text) => {
    mine('.eslintcache', text)
    mine('a.tsbuildinfo', text)
    expect((await unsaved(made.copy)).join()).toMatch(/2 ignored by git: .*eslintcache/)
  })
  it.each([[''], [',"dependencies":{}']])(
    'real packages keep it, also with the list of npm made last%s',
    async (more) => {
      mine('node_modules/a/index.js', 'an edit made before the list')
      mine('node_modules/.package-lock.json', `{"packages":{"node_modules/a":{}}${more}}`)
      await stays('node_modules')
    }
  )
  it('a link in place of a cache, or in one, keeps it', async () => {
    put(dir, 'away/a.js')
    symlinkSync(join(dir, 'away'), join(made.folder, '.pytest_cache'))
    await stays('.pytest_cache')
    rmSync(join(made.folder, '.pytest_cache'))
    mkdirSync(join(made.folder, '.vite/deps'), { recursive: true })
    symlinkSync(join(dir, 'away/a.js'), join(made.folder, '.vite/deps/a.js'))
    await stays('.vite/deps/a.js')
  })
  it('more folders than one line of the shell can carry keep it', async () => {
    const long = 'x'.repeat(200)
    const many = Array.from({ length: 800 }, (_, i) => `${long}${i}/__pycache__/`)
    expect(await notRebuildable(made.folder, many)).toHaveLength(800)
  })
  it('a file beside tracked ones in an ignored folder is seen', async () => {
    mine('dist/kept.js')
    g(made.folder, 'add', '-f', 'dist/kept.js')
    g(made.folder, 'commit', '-qm', 'dist')
    mine('dist/download.zip')
    await stays('dist/download.zip')
  })
  it('a repository in a cache keeps it', async () => {
    mkdirSync(join(made.folder, '.vite/deps'), { recursive: true })
    g(join(made.folder, '.vite/deps'), 'init', '-q')
    expect((await unsaved(made.copy)).join()).toContain('another repository inside')
  })
  it('why it stays is written down once, and again when that changes, without paths', async () => {
    const n = chat()
    const log = () => readFileSync(join(data.at, 'signals.log'), 'utf8').trim().split('\n')
    mine('.env')
    await dropCopy(n)
    await dropCopy(n)
    mine('dist/a.zip')
    mine('secret plan.txt')
    await dropCopy(n)
    await vi.waitFor(() => expect(log()).toHaveLength(2))
    expect(log()[0]).toMatch(/clean-up: kept ana-12345678: 1 ignored by git$/)
    expect(log()[1]).toMatch(/clean-up: kept ana-12345678: 1 not in a commit; 2 ignored by git$/)
  })
  it('nor when a link of the person leads into it', async () => {
    symlinkSync(made.folder, join(repo, 'secret link'))
    await dropCopy(chat())
    const log = () => readFileSync(join(data.at, 'signals.log'), 'utf8')
    await vi.waitFor(() => expect(log()).toMatch(/kept ana-12345678: leads into it\n$/))
  })
})
