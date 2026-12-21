import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import {
  begin,
  edit,
  hostPath,
  inside,
  intoCopy,
  key,
  letGo,
  local,
  locate,
  normal,
  plan
} from './claims'
import { readList, take, waitText, alsoText } from './claims'
import type { Chat } from './shared'

const now = new Date(2026, 11, 19, 14, 30).getTime()
const min = 60_000
import { agent, open, boss, board, fake } from './claims-fixture'

let dir: string
beforeEach(() => {
  dir = realpathSync(mkdtempSync(join(tmpdir(), 'claims with space ')))
})
afterEach(() => rmSync(dir, { recursive: true, force: true }))

describe('one file, one key', () => {
  it('in every spelling of a Windows drive', () => {
    const one = [
      ['C:\\Work\\My Plan.xlsx', '/'],
      ['c:/work/my plan.xlsx', '/'],
      ['/mnt/c/Work/My Plan.xlsx', '/home/me'],
      ['\\\\?\\C:\\Work\\My Plan.xlsx', '/'],
      ['My Plan.xlsx', 'C:\\Work'],
      ['.\\sub\\..\\My Plan.xlsx', 'C:\\Work\\'],
      ['../Work/My Plan.xlsx', '/mnt/c/Other'],
      ['/c/Work/My Plan.xlsx', 'C:\\Other'],
      ['\\Work\\My Plan.xlsx', 'C:\\Other'],
      ['C:\\Work\\My Plan.xlsx. ', '/']
    ].map(([path, folder]) => key(normal(path, folder)))
    expect(new Set(one)).toEqual(new Set(['c:/work/my plan.xlsx']))
  })
  it('inside Ubuntu, seen from both sides; capitals count there', () => {
    const one = [
      '/home/me/a.md',
      '\\\\wsl.localhost\\Ubuntu\\home\\me\\a.md',
      '//wsl$/ubuntu/home/me/a.md'
    ]
    expect(new Set(one.map((p) => normal(p)))).toEqual(new Set(['/home/me/a.md']))
    expect(normal('\\\\wsl$\\Ubuntu')).toBe('/')
    expect(key('/home/me/A.md', false)).not.toBe(key('/home/me/a.md', false))
    expect(key('/Users/me/A.md', true)).toBe(key('/Users/me/a.md', true))
    // A backslash in Ubuntu is a letter of the name; another server is another place.
    expect(normal('a\\b', '/home')).toBe('/home/a\\b')
    expect(normal('\\\\server\\share\\a')).toBe('//server/share/a')
  })
  it('keeps the ends of the disk and the home folder', () => {
    expect([normal('/'), normal('C:\\'), normal('/mnt/c'), normal('/..')]).toEqual([
      '/',
      'C:/',
      'C:/',
      '/'
    ])
    expect(normal('~/a', '/x', 'C:\\Users\\Me')).toBe('C:/Users/Me/a')
    expect(inside('/ab', '/a')).toBe(false)
    expect(inside('C:/a', 'C:/')).toBe(true)
  })
  it('opens each from where the app runs', () => {
    expect(hostPath('/home/me/a b', true)).toBe('\\\\wsl.localhost\\Ubuntu\\home\\me\\a b')
    expect(hostPath('C:/a/b', true)).toBe('C:\\a\\b')
    expect(hostPath('C:/a/b', false)).toBe('/mnt/c/a/b')
  })
  it('through real links: to a file, to a folder, and to what is still to be made', () => {
    mkdirSync(join(dir, 'real'))
    writeFileSync(join(dir, 'real/a.md'), '')
    symlinkSync('real', join(dir, 'short'))
    symlinkSync('real/a.md', join(dir, 'b.md'))
    symlinkSync('real/later.md', join(dir, 'c.md'))
    symlinkSync('loop', join(dir, 'loop'))
    expect(locate('short/a.md', dir)).toBe(`${dir}/real/a.md`)
    expect(locate('b.md', dir)).toBe(`${dir}/real/a.md`)
    expect(locate('short/new/x.md', dir)).toBe(`${dir}/real/new/x.md`)
    expect(locate('c.md', dir)).toBe(`${dir}/real/later.md`)
    expect(locate('loop/x', dir)).toBe(`${dir}/loop/x`)
  })
  it('ends although no disk answers', () => {
    const none = fake()
    expect(locate('\\\\server\\share\\x', '/', none)).toBe('//server/share/x')
    expect(locate('D:\\x\\y', '/', none)).toBe('D:/x/y')
    expect(locate('/x/y', '/', none)).toBe('/x/y')
  })
})

describe('the list a helper is started with', () => {
  it('tells paths from names', () => {
    writeFileSync(join(dir, 'Read me'), '')
    const text =
      'Budget.xlsx, chapters/, "a, b.txt"; Google Doc Plan, port 5001, localhost:5001, Makefile, Read me, src/app.ts:12, https://x.io/doc'
    expect(readList(text, dir)).toEqual([
      `${dir}/Budget.xlsx`,
      `${dir}/chapters`,
      `${dir}/a, b.txt`,
      'Google Doc Plan',
      'port 5001',
      'localhost:5001',
      `${dir}/Makefile`,
      `${dir}/Read me`,
      `${dir}/src/app.ts`,
      'https://x.io/doc'
    ])
  })
  it('takes a pattern as its folder, and the same thing once', () => {
    expect(readList('src/*.ts, src/**/x.ts, ./src', dir)).toEqual([`${dir}/src`])
    expect(readList('*', dir)).toEqual([dir])
    expect(readList('Port  5001, port 5001', dir)).toEqual(['Port  5001'])
    expect(readList(' , ', dir)).toEqual([])
  })
})

describe('without git: one writer, any number of readers', () => {
  it('a second writer waits and is told for whom; a free one starts', () => {
    const ana = agent('Ana')
    begin(ana, readList('chapters/, Google Doc Plan', dir), [], now)
    const ask = (text: string) =>
      plan(board(boss(), ana), { files: readList(text, dir), by: ['boss'] }, now)
    expect(ask('chapters/1.md').taken[0].who).toBe(ana)
    expect(ask('google doc  plan').taken).toHaveLength(1)
    expect(ask('Budget.xlsx')).toEqual({ taken: [], also: [] })
    // Nothing named is the whole folder; only reading asks for nothing.
    const all = plan(board(ana), { files: [dir], by: [] }, now)
    expect(waitText(all.taken, dir, now)).toBe('Waiting: The whole folder is with Ana since 14:30.')
    expect(plan(board(ana), { files: [], by: [] }, now).taken).toEqual([])
  })
  it('one that waits goes before a later one, never before itself', () => {
    const ana = agent('Ana')
    begin(ana, [`${dir}/a`], [], now)
    const ben = agent('Ben', {
      task: open({
        waits: { for: 'files', since: now },
        files: [{ path: dir, kind: 'planned', at: now }]
      })
    })
    const all = board(ana, ben)
    expect(plan(all, { files: [`${dir}/b`], by: [] }, now + 1).taken[0].who).toBe(ben)
    expect(
      plan(all, { files: [dir], by: [], id: 'Ben', since: now }, now + 1).taken.map((h) => h.who)
    ).toEqual([ana])
    // Waiting is not having: a running agent may still change that file.
    expect(edit(all, agent('Cleo'), 'b', dir, now).held).toBeUndefined()
  })
  it('holds an edit of a taken file, however it is written, with words why', () => {
    const ana = agent('Ana')
    const ben = agent('Ben')
    const all = board(boss(), ana, ben)
    writeFileSync(join(dir, 'Budget.xlsx'), '')
    symlinkSync('Budget.xlsx', join(dir, 'copy.xlsx'))
    expect(edit(all, ana, 'Budget.xlsx', dir, now)).toEqual({})
    expect(ana.task!.files).toEqual([{ path: `${dir}/Budget.xlsx`, kind: 'changed', at: now }])
    expect(edit(all, ben, `${dir}/copy.xlsx`, dir, now + min)).toEqual({
      held: 'Budget.xlsx is with Ana since 14:30. Do another part or ask your manager.',
      who: 'Ana'
    })
    expect(ben.task?.files).toBeUndefined()
    // Again by the one who has it: the first time stays.
    expect(edit(all, ana, 'Budget.xlsx', dir, now + min)).toEqual({})
    expect(ana.task!.files![0].at).toBe(now)
    expect(edit(all, ben, 'Budget.xlsx', dir, now + 24 * 60 * min).held).toContain(
      'since Dec 19, 14:30'
    )
  })
  it('one Windows file from a Windows and an Ubuntu chat', () => {
    const disk = fake(['C:\\Work', 'C:\\Work\\Budget.xlsx'])
    const ana = agent('Ana')
    const ben = agent('Ben')
    edit(board(ana, ben), ana, 'budget.XLSX', 'c:\\work', now, disk)
    expect(edit(board(ana, ben), ben, '/mnt/c/Work/Budget.xlsx', '/home/me', now, disk).who).toBe(
      'Ana'
    )
  })
  it('a reader that changes a file becomes its writer', () => {
    const ana = agent('Ana', { task: open({ reads: true }) })
    edit(board(ana), ana, 'a.md', dir, now)
    expect(ana.task).toMatchObject({ reads: undefined, files: [{ kind: 'changed' }] })
  })
  it('two that have the same file never hold each other', () => {
    const files = (at: number) => open({ files: [{ path: `${dir}/a`, kind: 'changed', at }] })
    const ana = agent('Ana', { task: files(now) })
    const ben = agent('Ben', { task: files(now + 1) })
    expect(edit(board(ana, ben), ana, 'a', dir, now + 2).held).toBeUndefined()
    expect(edit(board(ana, ben), ben, 'a', dir, now + 2).who).toBe('Ana')
  })
  it("leaves the programs' own notes alone", () => {
    const ana = agent('Ana')
    expect(edit(board(ana), ana, '/home/me/.claude/projects/x/memory/MEMORY.md', dir, now)).toEqual(
      {}
    )
    expect(ana.task).toBeUndefined()
    edit(board(ana), ana, '.claude/settings.json', dir, now)
    expect(ana.task!.files).toHaveLength(1)
  })
})

describe('letting go', () => {
  const held = (n: Chat, at = now) =>
    plan(board(boss(), n), { files: [`${dir}/a`], by: [] }, at).taken.length > 0
  it('when handed in or closed, not when it only stopped', () => {
    const ana = agent('Ana')
    begin(ana, [`${dir}/a`], [], now)
    expect(held(ana, now + 1e9)).toBe(true)
    ana.state = 'Stopped'
    expect(held(ana)).toBe(true)
    const words = edit(board(ana), agent('Ben'), 'a', dir, now).held
    expect(words).toContain('stopped before finishing')
    ana.archived = true
    expect(held(ana)).toBe(false)
    ana.archived = false
    ana.task!.state = 'handed in'
    expect(held(ana)).toBe(false)
    // Reopened: it asks afresh.
    letGo(ana)
    ana.task!.state = 'open'
    expect(held(ana)).toBe(false)
  })
  it("a manager's ten minutes after its last edit, and then it has no older right", () => {
    const m = boss()
    edit(board(m), m, 'a', dir, now)
    edit(board(m), m, 'a', dir, now + 5 * min)
    expect(held(m, now + 14 * min)).toBe(true)
    expect(held(m, now + 15 * min)).toBe(false)
    const ana = agent('Ana')
    begin(ana, [`${dir}/a`], [], now + 20 * min)
    expect(edit(board(m, ana), m, 'a', dir, now + 21 * min)).toMatchObject({
      held: 'a is with Ana since 14:50. Do another part or ask Ana.'
    })
  })
  it('a manager hands its own files to the helper it starts', () => {
    const m = boss()
    const ana = agent('Ana')
    edit(board(m), m, 'a', dir, now)
    expect(plan(board(m), { files: [`${dir}/a`], by: ['boss'] }, now).taken).toEqual([])
    begin(ana, [`${dir}/a`], [m], now)
    expect(m.task!.files).toEqual([])
    expect(edit(board(m, ana), m, 'a', dir, now).who).toBe('Ana')
  })
})

describe('with copies', () => {
  const from = '/work/app'
  const copy = (name: string) => ({ folder: `/copies/${name}`, branch: name, from, at: now })
  const disk = fake([], {}, { home: '/home/me' })
  const pair = () => [
    agent('Ana', { task: open({ copy: copy('ana') }) }),
    agent('Ben', { task: open({ copy: copy('ben') }) })
  ]
  it('allows the same file in two copies and says so once', () => {
    const [ana, ben] = pair()
    take(ana, intoCopy([`${from}/src/a.ts`, 'port 5001'], ana.task!.copy!), 'planned', now)
    expect(ana.task!.files![0].path).toBe('/copies/ana/src/a.ts')
    const all = board(ana, ben)
    const start = plan(all, { files: [`${from}/src`], by: [], copyOf: from }, now)
    expect(start.taken).toEqual([])
    expect(alsoText(start.also, from, now)).toBe(
      'src is also changed, in another copy, by Ana since 14:30. Both are joined, one after the other.'
    )
    expect(edit(all, ben, 'src/a.ts', '/copies/ben', now, disk).also).toContain('by Ana')
    expect(edit(all, ben, 'src/a.ts', '/copies/ben', now, disk)).toEqual({})
    // A port is one port, whatever the copy.
    expect(plan(all, { files: ['Port 5001'], by: [], copyOf: from }, now).taken).toHaveLength(1)
  })
  it("a helper stays out of the project's own folder and of another's copy", () => {
    const [ana, ben] = pair()
    expect(
      edit(board(ana, ben), ben, '/work/app/src/a.ts', '/copies/ben', now, disk).held
    ).toContain('Change it in your copy: /copies/ben/src/a.ts')
    expect(edit(board(ana, ben), ben, '/copies/ana/x', '/copies/ben', now, disk).who).toBe('Ana')
    // Handed in: whoever joins it may change it there.
    ana.task!.state = 'handed in'
    expect(edit(board(ana, boss()), boss(), '/copies/ana/x', from, now, disk).held).toBeUndefined()
  })
  it("a manager's edit in the project does not stop a copy", () => {
    const m = boss()
    const all = board(m, ...pair())
    edit(all, m, 'src/a.ts', from, now, disk)
    expect(plan(all, { files: [`${from}/src/a.ts`], by: [], copyOf: from }, now).taken).toEqual([])
  })
  it('on a Windows drive seen from Ubuntu, in the words of that chat', () => {
    const own = { folder: '/mnt/c/copies/ben', branch: 'ben', from: '/mnt/c/Work/app', at: now }
    const ana = agent('Ana', { task: open({ copy: { ...own, folder: '/mnt/c/copies/ana' } }) })
    const ben = agent('Ben', { task: open({ copy: own }) })
    const all = board(ana, ben)
    expect(edit(all, ben, 'C:\\work\\app\\a.ts', own.folder, now, disk).held).toBe(
      "a.ts is in the project's own folder. Change it in your copy: /mnt/c/copies/ben/a.ts. If it is not there, ask your manager."
    )
    expect(edit(all, ana, 'a.ts', '/mnt/c/copies/ana', now, disk)).toEqual({})
    expect(edit(all, ben, 'a.ts', own.folder, now, disk).also).toContain('a.ts is also changed')
  })
  it('knows this computer', () => {
    expect(local.real(dir)).toBe(dir)
    expect(local.real(join(dir, 'none'))).toBeUndefined()
  })
})
