import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { git, joined, removeCopy, unsaved, type Git } from './copies'
import type { Board, Chat } from './shared'

let dir: string
let repo: string
import { oldCopy, put, testGit } from './copy-fixture'
const g = (folder: string, ...args: string[]) => testGit(dir, folder, ...args)
const commit = (folder: string, name: string, text?: string) => {
  put(folder, name, text)
  g(folder, 'add', '-A')
  g(folder, 'commit', '-qm', name)
}
type Made = ReturnType<typeof oldCopy>
const start = async () => oldCopy(dir, repo, join(dir, 'kept copies'), 'ana-12345678')
const closed = (made: Made, more: Partial<Chat> = {}) =>
  ({
    id: 'a',
    name: 'Ana',
    archived: true,
    folder: made.folder,
    task: { state: 'handed in', at: 0, copy: made.copy },
    ...more
  }) as Chat
const remove = (made: Made, run?: Git) =>
  removeCopy([{ nodes: [closed(made)] } as unknown as Board], closed(made), run)
const branches = () => g(repo, 'branch', '--format=%(refname:short)').split('\n')

beforeEach(() => {
  dir = realpathSync(mkdtempSync(join(tmpdir(), 'copies with space ')))
  process.env.GIT_CEILING_DIRECTORIES = dir
  repo = join(dir, 'my project')
  mkdirSync(repo)
  g(repo, 'init', '-qb', 'main')
  put(repo, '.gitignore', 'node_modules/\n.env\n')
  commit(repo, 'src/a.ts')
})
afterEach(() => {
  delete process.env.GIT_CEILING_DIRECTORIES
  rmSync(dir, { recursive: true, force: true })
})

describe('joined', () => {
  it('by a merge, one by one, not before, and not by half', async () => {
    const made = await start()
    expect(await joined(made.copy)).toEqual({ joined: true, commits: 0 })
    commit(made.folder, 'one.ts')
    commit(made.folder, 'two.ts')
    expect(await joined(made.copy)).toEqual({
      joined: false,
      commits: 2,
      why: '2 commits not joined'
    })
    commit(repo, 'other.ts')
    g(repo, 'cherry-pick', `${made.copy.branch}~1`)
    expect((await joined(made.copy)).joined).toBe(false)
    g(repo, 'cherry-pick', made.copy.branch)
    expect((await joined(made.copy)).joined).toBe(true)
    g(repo, 'reset', '-q', '--hard', 'HEAD~2')
    expect((await joined(made.copy)).joined).toBe(false)
    g(repo, 'merge', '-q', made.copy.branch)
    expect(await joined(made.copy)).toEqual({ joined: true, commits: 0 })
  })
  it('not when a merge made in the copy was left out', async () => {
    const made = await start()
    commit(made.folder, 'one.ts')
    commit(repo, 'other.ts')
    g(made.folder, 'merge', '-q', '--no-ff', '-m', 'm', 'main')
    g(repo, 'cherry-pick', `${made.copy.branch}~1`)
    expect((await joined(made.copy)).joined).toBe(false)
  })
  it('never when the project is on no branch, or the answer fails', async () => {
    const made = await start()
    g(repo, 'checkout', '-q', '--detach')
    expect((await joined(made.copy)).joined).toBe(false)
    g(repo, 'checkout', '-q', 'main')
    g(repo, 'worktree', 'remove', made.folder)
    g(repo, 'branch', '-D', made.copy.branch)
    expect((await joined(made.copy)).joined).toBe(false)
  })
})

describe('removing', () => {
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

  it('only when joined: then the copy and its branch go, the project keeps the work', async () => {
    const made = await start()
    commit(made.folder, 'one.ts')
    await stays(made, '1 commit not joined')
    merge(made)
    expect(await remove(made)).toEqual({ removed: true, why: [] })
    expect(existsSync(made.folder)).toBe(false)
    expect(branches()).toEqual(['main'])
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
    const all = [{ nodes: [closed(made), other] } as unknown as Board]
    expect(await removeCopy(all, closed(made))).toEqual({
      removed: false,
      why: ['Ben still uses it']
    })
    const self = closed(made, { archived: false })
    expect((await removeCopy([{ nodes: [self] } as unknown as Board], self)).removed).toBe(false)
  })
  it('never when one single question to git fails', async () => {
    const made = await start()
    const asked: string[] = []
    await remove(made, async (folder, ...args) => {
      asked.push(args.join(' '))
      return args[0] === 'worktree' ? { code: 1, out: '', error: 'no' } : git(folder, ...args)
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
})
