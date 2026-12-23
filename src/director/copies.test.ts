import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { git, joined, makeCopy, project, removeCopy, unsaved, type Git, type Made } from './copies'
import type { Board, Chat } from './shared'

let dir: string
let repo: string
import { put, testGit } from './copy-fixture'
const g = (folder: string, ...args: string[]) => testGit(dir, folder, ...args)
const commit = (folder: string, name: string, text?: string) => {
  put(folder, name, text)
  g(folder, 'add', '-A')
  g(folder, 'commit', '-qm', name)
}
async function start(name = 'Ana', folder = repo): Promise<Made> {
  const p = await project(folder)
  if (!p.copies) {
    throw new Error(p.why)
  }
  return makeCopy(p, join(dir, 'kept copies'), { name, id: '12345678-9' }, Date.now())
}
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

describe('which folder can be copied', () => {
  it('a git project, also from a folder inside it', async () => {
    const head = g(repo, 'rev-parse', 'HEAD')
    expect(await project(repo)).toEqual({ copies: true, top: repo, sub: '', head })
    expect(await project(join(repo, 'src'))).toMatchObject({ top: repo, sub: 'src' })
  })
  it('not without git, without a commit, or when git does not have the folder', async () => {
    mkdirSync(join(dir, 'texts'))
    expect(await project(join(dir, 'texts'))).toEqual({ copies: false, why: 'No git.' })
    expect(await project(join(dir, 'missing'))).toMatchObject({ copies: false })
    mkdirSync(join(dir, 'new'))
    g(join(dir, 'new'), 'init', '-q')
    expect(await project(join(dir, 'new'))).toEqual({ copies: false, why: 'No commit yet.' })
    put(repo, 'notes/a.md')
    expect(await project(join(repo, 'notes'))).toMatchObject({ copies: false })
    expect(await project(join(repo, '.git'))).toMatchObject({ copies: false })
  })
})

describe('a new copy', () => {
  it('has its own folder and branch and leaves the project as it was', async () => {
    put(repo, 'src/a.ts', 'mine\n')
    const before = g(repo, 'status', '--porcelain')
    const made = await start('Ána Müller / 2')
    expect(made.copy).toMatchObject({ branch: 'director-ana-muller-2-12345678', from: repo })
    expect(readFileSync(join(made.folder, 'src/a.ts'), 'utf8')).toBe('x\n')
    expect(g(made.folder, 'branch', '--show-current')).toBe(made.copy.branch)
    expect(g(repo, 'status', '--porcelain')).toBe(before)
    expect(g(repo, 'branch', '--show-current')).toBe('main')
  })
  it('is told what it lacks', async () => {
    put(repo, 'src/a.ts', 'mine\n')
    put(repo, 'new file.md')
    put(repo, '.env')
    put(repo, 'node_modules/x/index.js')
    mkdirSync(join(repo, 'inner'))
    g(join(repo, 'inner'), 'init', '-qb', 'main')
    commit(join(repo, 'inner'), 'i.txt')
    const { told } = await start()
    expect(told).toContain('not in a commit: src/a.ts, inner/, new file.md;')
    expect(told).toContain('ignored by git: .env, node_modules/)')
    g(repo, 'add', 'inner')
    g(repo, 'commit', '-qam', 'inner')
    expect((await start('Ben')).told).toContain('projects inside it: inner')
  })
  it('starts in the same folder inside, and a nested repository is a project of its own', async () => {
    const sub = await start('Ana', join(repo, 'src'))
    expect(sub.folder).toBe(join(sub.copy.folder, 'src'))
    const inner = join(repo, 'inner')
    mkdirSync(inner)
    g(inner, 'init', '-qb', 'main')
    commit(inner, 'i.txt')
    const made = await start('Ben', inner)
    expect(made.copy.from).toBe(inner)
    expect(existsSync(join(made.folder, 'i.txt'))).toBe(true)
  })
  it('is refused inside the project and on a folder that is there', async () => {
    const p = await project(repo)
    const who = { name: 'Ana', id: '1' }
    await expect(makeCopy(p as never, join(repo, 'copies'), who, 0)).rejects.toThrow(
      'inside the project'
    )
    await start()
    await expect(start()).rejects.toThrow('there already')
  })
  it('is good although a hook of the project fails, and a refusal of git says so', async () => {
    put(repo, '.git/hooks/post-checkout', '#!/bin/sh\nexit 1\n')
    execFileSync('chmod', ['+x', join(repo, '.git/hooks/post-checkout')])
    expect(existsSync((await start()).folder)).toBe(true)
    g(repo, 'branch', 'director-ben-12345678')
    await expect(start('Ben')).rejects.toThrow('Could not make a copy')
  })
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
