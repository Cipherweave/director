import { execFileSync, spawn } from 'node:child_process'
import { once } from 'node:events'
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  realpathSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { git, joined, removeCopy, unsaved, type Git } from './copies'
import { canLook, inTheWay, lookCommand } from './copy-look'
import { open } from './starts'
import { dropCopy } from './worker-close'
import type * as Runtime from './runtime'
import type { Board, Chat, View } from './shared'

let dir: string
let repo: string
// The app's data folder of these tests: closed tabs are read from it.
const data = vi.hoisted(() => ({ at: '' }))
vi.mock('./runtime', async (actual) => {
  const real = await actual<typeof Runtime>()
  return Object.defineProperty({ ...real }, 'root', { get: () => data.at })
})
import { oldCopy, put, testGit } from './copy-fixture'
const g = (folder: string, ...args: string[]) => testGit(dir, folder, ...args)
const commit = (folder: string, name: string, text?: string) => {
  put(folder, name, text)
  g(folder, 'add', '-A')
  g(folder, 'commit', '-qm', name)
}
type Made = ReturnType<typeof oldCopy>
const start = async (name = 'ana-12345678') => oldCopy(dir, repo, join(dir, 'kept copies'), name)
const closed = (made: Made, more: Partial<Chat> = {}) =>
  ({
    id: 'a',
    name: 'Ana',
    archived: true,
    folder: made.folder,
    task: { state: 'handed in', at: 0, copy: made.copy },
    ...more
  }) as Chat
const board = (...nodes: Chat[]) => [{ run: 'open', nodes }] as unknown as Board[]
const remove = (made: Made, run?: Git, look?: typeof inTheWay) =>
  removeCopy(() => board(closed(made)), closed(made), { run, look })
const branches = () => g(repo, 'branch', '--format=%(refname:short)').split('\n')

beforeEach(() => {
  dir = realpathSync(mkdtempSync(join(tmpdir(), 'copies with space ')))
  process.env.GIT_CEILING_DIRECTORIES = dir
  repo = join(dir, 'my project')
  mkdirSync(repo)
  data.at = join(dir, 'data')
  mkdirSync(data.at)
  g(repo, 'init', '-qb', 'main')
  put(repo, '.gitignore', 'node_modules/\n.env\n')
  commit(repo, 'src/a.ts')
})
afterEach(() => {
  delete process.env.GIT_CEILING_DIRECTORIES
  rmSync(dir, { recursive: true, force: true })
})

describe('joined', () => {
  const is = async (made: Made) => (await joined(made.copy)).joined
  /** What a fetch or a push leaves here; no remote is asked. */
  const remote = (name: string, at: string) => g(repo, 'update-ref', `refs/remotes/${name}`, at)
  it('by its last commit in another branch, not before, and not by half', async () => {
    const made = await start()
    expect(await joined(made.copy)).toEqual({ joined: true, commits: 0 })
    commit(made.folder, 'one.ts')
    commit(made.folder, 'two.ts')
    const why = '2 commits not joined'
    expect(await joined(made.copy)).toEqual({ joined: false, commits: 2, why })
    g(repo, 'merge', '-q', `${made.copy.branch}~1`)
    expect(await joined(made.copy)).toMatchObject({ joined: false, commits: 1 })
    g(repo, 'merge', '-q', made.copy.branch)
    expect(await joined(made.copy)).toEqual({ joined: true, commits: 0 })
  })
  it('also in a branch the project folder is not on, here or on a remote', async () => {
    const made = await start()
    commit(made.folder, 'one.ts')
    g(repo, 'branch', 'release', made.copy.branch)
    expect(await is(made)).toBe(true)
    g(repo, 'checkout', '-q', '--detach')
    expect(await is(made)).toBe(true)
    g(repo, 'branch', '-D', 'release')
    expect(await is(made)).toBe(false)
    remote('origin/main', made.copy.branch)
    expect(await is(made)).toBe(true)
  })
  it('never by its own branch on a remote, by a second name of that, by a tag or a stash', async () => {
    const made = await start()
    commit(made.folder, 'one.ts')
    remote(`origin/${made.copy.branch}`, made.copy.branch)
    remote(`team/fork/${made.copy.branch}`, made.copy.branch)
    g(repo, 'symbolic-ref', 'refs/remotes/origin/HEAD', `refs/remotes/origin/${made.copy.branch}`)
    g(repo, 'tag', 'v1', made.copy.branch)
    g(repo, 'update-ref', 'refs/stash', made.copy.branch)
    expect(await is(made)).toBe(false)
  })
  it('never when its branch is gone or git gives no answer', async () => {
    const made = await start()
    expect(
      (await joined(made.copy, async () => ({ code: null, out: '0', error: '' }))).joined
    ).toBe(false)
    g(repo, 'worktree', 'remove', made.folder)
    g(repo, 'branch', '-D', made.copy.branch)
    expect(await is(made)).toBe(false)
  })
})

describe.runIf(process.platform === 'linux')('removing', () => {
  const stays = async (made: Made, why: string) => {
    const r = await remove(made)
    expect(r.removed).toBe(false)
    expect(r.why.join('; ')).toContain(why)
    expect(existsSync(made.folder)).toBe(true)
    expect(branches()).toContain(made.copy.branch)
  }
  const merge = (made: Made) => g(repo, 'merge', '-q', made.copy.branch)

  // The costly questions walk the whole history, and every closed helper's copy gets them.
  it('not joined: stops before the costly questions', async () => {
    const made = await start()
    commit(made.folder, 'one.ts')
    const asked: string[] = []
    await remove(made, (folder, ...args) => (asked.push(args[0]), git(folder, ...args)))
    expect(asked).not.toContain('status')
    expect(asked).not.toContain('ls-files')
  })

  it('only when joined: then the copy goes, its branch and the work in the project stay', async () => {
    const made = await start()
    commit(made.folder, 'one.ts')
    await stays(made, '1 commit not joined')
    merge(made)
    expect(await remove(made)).toEqual({ removed: true, why: [] })
    expect(existsSync(made.folder)).toBe(false)
    expect(branches()).toEqual([made.copy.branch, 'main'])
    expect(existsSync(join(repo, 'one.ts'))).toBe(true)
    expect(g(repo, 'worktree', 'list').split('\n')).toHaveLength(1)
  })
  it('never with a changed, a new, a staged or an ignored file', async () => {
    const made = await start()
    put(made.folder, 'src/a.ts', 'changed\n')
    await stays(made, 'not in a commit: src/a.ts')
    g(made.folder, 'add', '-A')
    await stays(made, 'not in a commit: src/a.ts')
    g(made.folder, 'reset', '-q', '--hard')
    put(made.folder, 'result.csv')
    await stays(made, 'result.csv')
    rmSync(join(made.folder, 'result.csv'))
    put(made.folder, '.env')
    await stays(made, 'ignored by git: .env')
    rmSync(join(made.folder, '.env'))
    expect((await remove(made)).removed).toBe(true)
  })
  it('also when the person turned off the list of new files', async () => {
    const made = await start()
    g(repo, 'config', 'status.showUntrackedFiles', 'no')
    put(made.folder, 'result.csv')
    await stays(made, 'result.csv')
  })
  it('never with its own stash; one of another chat does not count', async () => {
    const made = await start()
    put(repo, 'src/a.ts', 'of the person\n')
    g(repo, 'stash')
    expect(await unsaved(made.copy)).toEqual([])
    put(made.folder, 'src/a.ts', 'changed\n')
    g(made.folder, 'stash', 'push', '-m', 'later')
    await stays(made, '1 stashed')
    g(made.folder, 'stash', 'drop')
    g(made.folder, 'checkout', '-q', '--detach')
    put(made.folder, 'src/a.ts', 'changed\n')
    g(made.folder, 'stash')
    g(made.folder, 'checkout', '-q', made.copy.branch)
    await stays(made, '1 stashed')
  })
  it('never with commits that no branch has, but an amended one is replaced', async () => {
    const made = await start()
    commit(made.folder, 'one.ts')
    g(made.folder, 'commit', '-q', '--amend', '-m', 'better')
    merge(made)
    expect(await unsaved(made.copy)).toEqual([])
    commit(made.folder, 'two.ts')
    g(made.folder, 'reset', '-q', '--hard', 'HEAD~1')
    await stays(made, '1 commit on no branch')
  })
  it('never on no branch or on another one', async () => {
    const made = await start()
    g(made.folder, 'checkout', '-q', '--detach')
    commit(made.folder, 'one.ts')
    await stays(made, '1 commit on no branch')
    g(made.folder, 'checkout', '-qb', 'more')
    await stays(made, 'on another branch')
  })
  it('never with a repository inside, also one git does not show', async () => {
    const made = await start()
    mkdirSync(join(made.folder, 'tool'))
    g(join(made.folder, 'tool'), 'init', '-q')
    await stays(made, 'another repository inside')
    rmSync(join(made.folder, 'tool'), { recursive: true })
    g(join(made.folder, 'src'), 'init', '-qb', 'main')
    expect(g(made.folder, 'status', '--porcelain')).toBe('')
    await stays(made, 'another repository inside')
  })
  it('never with a change git was told to overlook', async () => {
    const made = await start()
    g(made.folder, 'update-index', '--assume-unchanged', 'src/a.ts')
    put(made.folder, 'src/a.ts', 'changed\n')
    expect(g(made.folder, 'status', '--porcelain')).toBe('')
    await stays(made, 'told to overlook')
  })
  it('never while someone works in it', async () => {
    const made = await start()
    const other = closed(made, {
      id: 'b',
      name: 'Ben',
      archived: false,
      folder: join(made.folder, 'src')
    })
    const all = board(closed(made), other)
    expect(await removeCopy(() => all, closed(made))).toEqual({
      removed: false,
      why: ['Ben still uses it']
    })
    const self = closed(made, { archived: false })
    expect((await removeCopy(() => board(self), self)).removed).toBe(false)
  })
  it('never when one single question to git fails', async () => {
    const made = await start()
    const asked: string[] = []
    await remove(made, async (folder, ...args) => {
      asked.push(args.join(' '))
      return args.includes('remove') ? { code: 1, out: '', error: 'no' } : git(folder, ...args)
    })
    for (const bad of new Set(asked)) {
      const r = await remove(made, async (folder, ...args) =>
        args.join(' ') === bad ? { code: null, out: '', error: '' } : git(folder, ...args)
      )
      expect([bad, r.removed, r.why.length > 0]).toEqual([bad, false, true])
    }
    expect(asked.length).toBeGreaterThan(8)
    expect(existsSync(made.folder)).toBe(true)
  })
  it('a copy whose folder is gone keeps its branch', async () => {
    const made = await start()
    commit(made.folder, 'one.ts')
    merge(made)
    rmSync(made.folder, { recursive: true })
    expect((await remove(made)).why).toEqual(['the folder could not be checked'])
    expect(branches()).toContain(made.copy.branch)
  })
  it('never with a merge that is begun, or marks and commits only it knows', async () => {
    const made = await start()
    g(made.folder, 'checkout', '-qb', 'side')
    g(made.folder, 'commit', '-q', '--allow-empty', '-m', 'side')
    g(made.folder, 'checkout', '-q', made.copy.branch)
    g(made.folder, 'merge', '-q', '--no-ff', '--no-commit', 'side')
    expect(g(made.folder, 'status', '--porcelain')).toBe('')
    await stays(made, 'a merge or the like')
    g(made.folder, 'merge', '--abort')
    g(made.folder, 'update-ref', 'refs/worktree/mine', 'side')
    await stays(made, 'marks of its own')
  })
  it('never when git keeps no history of it', async () => {
    g(repo, 'config', 'core.logAllRefUpdates', 'false')
    await stays(await start(), 'could not be checked')
  })
  it('never one that a closed tab names; the saved file of an open tab does not count', async () => {
    const made = await start()
    const file = `run-${'a'.repeat(8)}-bbbb-cccc-dddd-${'e'.repeat(12)}.json`
    put(data.at, file, JSON.stringify({ board: { nodes: [{ folder: made.folder }] } }))
    await stays(made, 'a closed tab names it')
    renameSync(join(data.at, file), join(data.at, 'run-open.json'))
    data.at = join(dir, 'gone')
    await stays(made, 'closed tabs could not be read')
    data.at = join(dir, 'data')
    expect((await remove(made)).removed).toBe(true)
  })
  const saved = (at: string, data: object) => {
    put(at, `run-${'a'.repeat(8)}-bbbb-cccc-dddd-${'e'.repeat(12)}.json`, JSON.stringify(data))
    return () => rmSync(at, { recursive: true })
  }
  it('never one that a closed tab names in another spelling, or through a link', async () => {
    const made = await start()
    symlinkSync(join(dir, 'kept copies'), join(dir, 'short'))
    for (const folder of [
      `\\\\wsl.localhost\\Ubuntu${made.folder.replaceAll('/', '\\')}\\src`,
      join(dir, 'short/ana-12345678')
    ]) {
      const forget = saved(data.at, { board: { nodes: [{ name: 'Ben', folder }] } })
      await stays(made, 'a closed tab names it')
      forget()
      mkdirSync(data.at)
    }
  })
  it('never one that a second Director beside this one knows, from an open or a closed tab', async () => {
    data.at = join(dir, 'director/data')
    mkdirSync(data.at, { recursive: true })
    const made = await start()
    const dev = join(dir, 'director-dev/data')
    // A program of that name is no second Director.
    put(dir, 'director-appimage')
    put(dev, 'director.json', JSON.stringify({ others: [{ board: { nodes: [made] } }] }))
    await stays(made, 'another Director names it')
    rmSync(join(dev, 'director.json'))
    put(dev, 'director.json', '{"board":{"nodes":[{"fol')
    await stays(made, 'could not be read in full')
    put(dev, 'director.json', '{"board":{"nodes":[]}}\n')
    // What it changed since it last wrote its store whole.
    const step = JSON.stringify([[['board', 'nodes', 0, 'folder'], join(made.folder, 'src')]])
    put(dev, 'director.json.changes', `mark\n${step}\n`)
    await stays(made, 'another Director names it')
    put(dev, 'director.json.changes', `mark\n${step.slice(0, 12)}`)
    await stays(made, 'could not be read in full')
    rmSync(join(dev, 'director.json.changes'))
    const forget = saved(dev, { nodes: [made] })
    await stays(made, 'another Director names it')
    forget()
    expect((await remove(made)).removed).toBe(true)
  })
  it('never when the chat is opened again during the very last look', async () => {
    const made = await start()
    const n = closed(made)
    const { removed, why } = await removeCopy(() => board(n), n, {
      look: async (_, trees) => (trees || (n.archived = false), undefined)
    })
    expect([removed, why]).toEqual([false, ['Ana still uses it']])
  })
  it('never the folder of an open tab, where a chat without its own stands', async () => {
    const made = await start()
    const n = closed(made)
    const view = { board: board(n)[0], folder: join(made.folder, 'src') } as View
    open.add(view)
    try {
      await dropCopy(n)
      expect([existsSync(made.folder), n.task?.copy?.joined]).toEqual([true, undefined])
      view.folder = repo
      await dropCopy(n)
      expect(existsSync(made.folder)).toBe(false)
    } finally {
      open.delete(view)
    }
  })
  it('asks only the open boards after the last look: saved ones would make it wait', async () => {
    const made = await start()
    const n = closed(made)
    const { removed } = await removeCopy(() => board(n), n, {
      // From then on every question about saved boards would fail.
      look: async (_, trees) => (trees || (data.at = join(dir, 'gone')), undefined)
    })
    expect(removed).toBe(true)
  })
  it('never with a file git sees only through a filter, whichever way it is named', async () => {
    g(repo, 'config', 'filter.strip.clean', "sed '/^OUT/d'")
    put(repo, 'deep/.gitattributes', '*.ipynb filter=strip\n*.txt -filter\n')
    put(repo, 'deep/n.ipynb', 'code\n')
    commit(repo, 'deep/plain.txt')
    const made = await start()
    commit(made.folder, 'deep/n.ipynb', 'code 2\nOUT three hours of work\n')
    merge(made)
    expect(g(made.folder, 'status', '--porcelain')).toBe('')
    await stays(made, 'only through a filter: deep/n.ipynb')
    const other = await start('ben-12345678')
    g(other.folder, 'rm', '-q', 'deep/n.ipynb')
    g(other.folder, 'commit', '-qm', 'without')
    g(repo, 'merge', '-q', other.copy.branch)
    expect((await remove(other)).removed).toBe(true)
  })
  it('sees a commit on no branch also with long names, and with signatures shown', async () => {
    rmSync(join(repo, '.git'), { recursive: true })
    g(repo, 'init', '-qb', 'main', '--object-format=sha256')
    commit(repo, 'src/b.ts')
    const made = await start()
    g(made.folder, 'checkout', '-q', '--detach')
    commit(made.folder, 'lost.ts')
    g(made.folder, 'checkout', '-q', made.copy.branch)
    await stays(made, '1 commit on no branch')
    const asked: string[] = []
    await remove(made, (f, ...args) => (asked.push(args.join(' ')), git(f, ...args)))
    const logs = asked.filter((a) => / (?:log|stash) /.test(` ${a}`))
    expect(logs).toHaveLength(2)
    expect(logs.every((a) => a.startsWith('-c log.showSignature=false '))).toBe(true)
  })
  it('never with a commit that an ended rebase or a series of patches left behind', async () => {
    const made = await start()
    commit(made.folder, 'one.ts')
    commit(made.folder, 'two.ts')
    merge(made)
    g(made.folder, '-c', "sequence.editor=sed -i 's/^pick/edit/'", 'rebase', '-qi', 'HEAD~2')
    commit(made.folder, 'new.ts')
    g(made.folder, 'rebase', '--abort')
    expect(g(made.folder, 'reflog', '-1')).toContain('rebase (abort)')
    await stays(made, 'on no branch')

    const third = await start('eva-12345678')
    g(third.folder, 'checkout', '-q', '--detach')
    commit(third.folder, 'lost.ts')
    g(third.folder, 'rebase', '-q', 'main', third.copy.branch)
    expect(g(third.folder, 'reflog', '-1')).toContain('rebase: checkout')
    await stays(third, '1 commit on no branch')

    const other = await start('ben-12345678')
    g(repo, 'checkout', '-qb', 'patches')
    commit(repo, 'three.ts')
    commit(repo, 'src/a.ts', 'theirs\n')
    g(repo, 'format-patch', '-q', '-2', '-o', join(dir, 'patches'))
    g(repo, 'checkout', '-q', 'main')
    g(repo, 'branch', '-D', 'patches')
    commit(other.folder, 'src/a.ts', 'mine\n')
    g(repo, 'merge', '-q', other.copy.branch)
    const patches = readdirSync(join(dir, 'patches')).map((name) => join(dir, 'patches', name))
    expect(() => g(other.folder, 'am', '-q', ...patches)).toThrow()
    g(other.folder, 'am', '--abort')
    expect(g(other.folder, 'reflog', '-1')).toContain('am --abort')
    await stays(other, '1 commit on no branch')
  })
  it('never between two patches of a series, which no other mark tells', async () => {
    const made = await start()
    commit(made.folder, 'src/a.ts', 'mine\n')
    merge(made)
    g(repo, 'checkout', '-qb', 'patch', 'HEAD~1')
    commit(repo, 'src/a.ts', 'theirs\n')
    const patch = g(repo, 'format-patch', '-1', '-o', join(dir, 'patches'))
    g(repo, 'checkout', '-q', 'main')
    expect(() => g(made.folder, 'am', '-q', patch)).toThrow()
    expect(g(made.folder, 'status', '--porcelain')).toBe('')
    await stays(made, 'a merge or the like is begun')
    g(made.folder, 'am', '--abort')
    const own = g(made.folder, 'rev-parse', '--git-dir')
    for (const name of ['rebase-merge', 'sequencer']) {
      mkdirSync(join(own, name))
      await stays(made, 'a merge or the like is begun')
      rmSync(join(own, name), { recursive: true })
    }
    expect((await remove(made)).removed).toBe(true)
  })
  it('never when something changes while its links are looked at', async () => {
    const made = await start()
    const during = async (act: () => void) => {
      const r = await remove(made, undefined, async () => (act(), undefined))
      expect([r.removed, existsSync(made.folder)]).toEqual([false, true])
    }
    await during(() => put(made.folder, '.env'))
    rmSync(join(made.folder, '.env'))
    await during(() => commit(made.folder, 'late.ts'))
    g(repo, 'merge', '-q', made.copy.branch)
    const n = closed(made)
    const again = await removeCopy(() => board(n), n, {
      look: async () => ((n.archived = false), undefined)
    })
    expect(again.why).toEqual(['Ana still uses it'])
    const last = await remove(made, undefined, async (_, trees) => (trees ? undefined : 'in use'))
    expect(last).toEqual({ removed: false, why: ['in use'] })
  })
  it('only the shape the app made, and only what git lists: never the project itself', async () => {
    const made = await start()
    const other = (copy: object) => remove({ ...made, copy: { ...made.copy, ...copy } })
    expect((await other({ branch: 'main' })).why).toEqual(['it is not a copy the app made'])
    g(repo, 'checkout', '-qb', 'director-my project'.replace(' ', '-'))
    renameSync(repo, join(dir, 'my-project'))
    repo = join(dir, 'my-project')
    const own = await other({ folder: repo, from: repo, branch: 'director-my-project' })
    expect(own.why).toEqual(['git does not list it as a copy'])
    expect((await other({ folder: 'C:/x/ana', branch: 'director-ana' })).why).toEqual([
      'what uses it can be seen only inside Linux'
    ])
    expect([canLook('/x', 'darwin'), canLook('/x', 'win32'), canLook('C:/x', 'win32')]).toEqual([
      false,
      true,
      false
    ])
  })
  it('a link in it goes, never what it points to; odd names are no trouble', async () => {
    const away = join(dir, 'a way')
    put(away, 'work.txt')
    const made = await start("it's-$(id)-é")
    symlinkSync(away, join(made.folder, 'out side'))
    g(made.folder, 'add', '-A')
    g(made.folder, 'commit', '-qm', 'link')
    merge(made)
    expect(await remove(made)).toEqual({ removed: true, why: [] })
    expect(existsSync(join(away, 'work.txt'))).toBe(true)
  })
  it('its folder replaced by a link: what stands there is not touched', async () => {
    const made = await start()
    const moved = join(dir, 'moved')
    renameSync(made.folder, moved)
    symlinkSync(moved, made.folder)
    expect((await remove(made)).removed).toBe(false)
    expect(existsSync(join(moved, 'src/a.ts'))).toBe(true)
  })
  it('killed in the middle: the rest stays and is never taken for a whole one', async () => {
    const made = await start()
    for (let i = 0; i < 20; i++) {
      put(made.folder, `many/${i}.ts`)
    }
    commit(made.folder, 'more.ts')
    merge(made)
    // As git leaves it: some files gone, the copy still listed.
    rmSync(join(made.folder, 'many'), { recursive: true })
    await stays(made, 'not in a commit')
    // Or its own .git gone first: git must not answer for a repository around it.
    rmSync(join(made.folder, '.git'))
    await stays(made, 'the folder could not be checked')
  })
  it('is written down before and after, and only once', async () => {
    const made = await start()
    const n = closed(made)
    const view = { board: board(n)[0] } as View
    const log = () => readFileSync(join(data.at, 'signals.log'), 'utf8').trim().split('\n')
    open.add(view)
    try {
      await dropCopy(n)
      await dropCopy(n)
      expect([existsSync(made.folder), !!n.task?.copy?.joined]).toEqual([false, true])
      await vi.waitFor(() => expect(log()).toHaveLength(2))
      expect(log()[0]).toContain(`clean-up: removing the finished copy ana-12345678`)
      expect(log()[1]).toContain('its branch stays')
      expect(log().join()).not.toContain(dir)
    } finally {
      open.delete(view)
    }
  })
  it('git that refuses at the very end leaves all of it', async () => {
    const made = await start()
    g(repo, 'worktree', 'lock', made.folder)
    await stays(made, '')
    expect(existsSync(join(made.folder, 'src/a.ts'))).toBe(true)
  })
})

describe.runIf(process.platform === 'linux')('the look at links and programs', () => {
  const beside = (name: string) => {
    const at = join(dir, 'kept copies', name)
    mkdirSync(at, { recursive: true })
    return at
  }
  const look = (made: Made) => inTheWay(made.folder, [repo, made.folder])

  it('free when nothing is there, also with links that lead elsewhere or in a circle', async () => {
    const made = await start()
    const other = beside('other')
    symlinkSync('../ana-123456789', join(other, 'like it'))
    symlinkSync('me', join(other, 'me'))
    symlinkSync('two\nlines', join(other, "$(x)\n* 'odd"))
    symlinkSync(join(dir, 'gone/x'), join(other, 'gone'))
    symlinkSync(other, join(made.folder, 'out'))
    expect(await look(made)).toBe(undefined)
  })
  it.each([
    ['whole', (c: string) => c],
    ['borrowed packages', (c: string) => join(c, 'node_modules')],
    ['with an odd name', (c: string) => join(c, "$(x)\n* 'odd")],
    ['relative', () => '../ana-12345678/node_modules/a'],
    ['to something not there any more', (c: string) => join(c, 'gone/x')]
  ])('a link into it keeps it: %s', async (_, to) => {
    const made = await start()
    put(made.folder, 'node_modules/a/index.js')
    symlinkSync(to(made.folder), join(beside('other'), 'node_modules'))
    expect(await look(made)).toMatch(/leads into it/)
    expect((await remove(made)).removed).toBe(false)
  })
  it('a link among the packages of the project, and one through the copy to a store', async () => {
    const made = await start()
    mkdirSync(join(repo, 'node_modules/@me'), { recursive: true })
    symlinkSync(join(made.folder, 'src'), join(repo, 'node_modules/@me/tool'))
    expect(await look(made)).toMatch(/@me\/tool leads into it/)
    rmSync(join(repo, 'node_modules'), { recursive: true })
    const store = join(dir, 'store')
    mkdirSync(store)
    symlinkSync(store, join(made.folder, 'node_modules'))
    symlinkSync(join(made.folder, 'node_modules'), join(beside('other'), 'node_modules'))
    expect(await look(made)).toMatch(/leads into it/)
  })
  it.each(['.pnpm/tool@1/node_modules/tool', '.bun/@me+tool@1/node_modules/@me/tool'])(
    'a link in the store of the packages: %s',
    async (name) => {
      const made = await start()
      const at = join(repo, 'node_modules', name)
      mkdirSync(dirname(at), { recursive: true })
      symlinkSync('../tool', join(dirname(at), 'other'))
      expect(await look(made)).toBe(undefined)
      symlinkSync(made.folder, at)
      expect(await look(made)).toMatch(/leads into it/)
    }
  )
  it('a git hook of the project that leads into it', async () => {
    const made = await start()
    mkdirSync(join(repo, '.git/hooks'), { recursive: true })
    symlinkSync(join(made.folder, 'src/a.ts'), join(repo, '.git/hooks/post-commit'))
    expect(await look(made)).toMatch(/hooks\/post-commit leads into it/)
  })
  it('a project that is itself deep in a folder with such a name is looked at too', async () => {
    const made = await start()
    const deep = join(dir, 'node_modules/a/b/c')
    mkdirSync(deep, { recursive: true })
    symlinkSync(made.folder, join(deep, 'link'))
    expect(await inTheWay(made.folder, [deep, made.folder])).toMatch(/c\/link leads into it/)
  })
  it('mounted somewhere else, told by its disk and its place there', async () => {
    const made = await start()
    const at = join(dir, 'mounts')
    const said = (...mounts: string[]) => {
      writeFileSync(at, mounts.map((m, i) => `${i + 20} 1 ${m} rw - ext4 /dev/x rw\n`).join(''))
      const script = lookCommand(made.folder).replace('/proc/self/mountinfo', at)
      return execFileSync('sh', ['-c', script]).toString().trim()
    }
    const top = dir.replaceAll(' ', '\\040')
    const disk = [`8:1 / /`, `8:2 /@home ${top}`]
    expect(said(...disk, '8:1 / /mnt/all', '8:3 /@home/kept\\040copies/ana-12345678 /b')).toBe(
      'free'
    )
    expect(said(...disk, '8:2 /@home/kept\\040copies/ana-123456789 /b')).toBe('free')
    expect(said(...disk, '8:2 /@home/kept\\040copies/ana-12345678/src /b')).toBe(
      'it is mounted at /b too'
    )
  })
  it('out of time: it says so, and its search ends with it', async () => {
    const made = await start()
    const tools = join(dir, 'tools')
    put(tools, 'find', `#!/bin/sh\necho $$ > '${dir}/pid'\nexec sleep 30\n`)
    chmodSync(join(tools, 'find'), 0o755)
    const script = lookCommand(made.folder, [repo, made.folder]).replace('alarm 100', 'alarm 1')
    const env = { ...process.env, PATH: `${tools}:${process.env.PATH}` }
    const said = execFileSync('sh', ['-c', script], { env, timeout: 20_000 }).toString()
    expect(said).toContain('could not be read in time')
    const pid = Number(readFileSync(join(dir, 'pid'), 'utf8'))
    await vi.waitFor(() => expect(() => process.kill(pid, 0)).toThrow())
  })
  it.skipIf(process.getuid?.() === 0)('a folder it may not read is a doubt', async () => {
    const made = await start()
    const shut = beside('shut')
    chmodSync(shut, 0)
    const said = await look(made)
    chmodSync(shut, 0o755)
    expect(said).toMatch(/could not be read/)
  })
  it('a program in it, given it, or hiding where it works', async () => {
    const made = await start()
    const hide = 'require 5; syscall(157, 4, 0) == 0 or die; $| = 1; print 1; sleep 30'
    for (const [cwd, args, why] of [
      [join(made.folder, 'src'), ['-e', '$| = 1; print 1; sleep 30'], /uses it/],
      [dir, ['-e', '$| = 1; print 1; sleep 30', join(made.folder, 'x')], /uses it/],
      ...(process.arch === 'x64' ? [[made.folder, ['-e', hide], /does not show/] as const] : [])
    ] as const) {
      const child = spawn('perl', args, { cwd, stdio: ['ignore', 'pipe', 'inherit'] })
      await once(child.stdout, 'data')
      expect(await look(made)).toMatch(why)
      child.kill()
      await once(child, 'exit')
    }
    expect(await look(made)).toBe(undefined)
  })
  it('without the tools, or with a copy on a Windows disk: a doubt', async () => {
    const made = await start()
    const path = process.env.PATH
    process.env.PATH = join(dir, 'nothing')
    expect(await look(made)).toMatch(/could not be read/)
    process.env.PATH = path
    expect(await inTheWay(made.folder, ['/mnt/c/work', made.folder])).toMatch(/Windows disk/)
  })
})
