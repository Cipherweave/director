import { execFileSync } from 'node:child_process'
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

const full = vi.hoisted(() => ({ why: '', asked: 0 }))
vi.mock('./capacity', () => ({
  checkDisk: async () => {
    full.asked++
    if (full.why) throw new Error(full.why)
  }
}))
import { open, toTask } from './starts'
import { rest } from './setup'
import { paused, resume } from './resume'
import { workers } from './workers'
import { flags } from './commands'
import { saveBoard, type Chat, type View } from './shared'

let folder = ''
const git = (at: string, ...args: string[]) =>
  execFileSync('git', ['-C', at, '-c', 'user.name=t', '-c', 'user.email=t@t', ...args]).toString()
beforeEach(() => {
  folder = realpathSync(mkdtempSync(join(tmpdir(), 'starts-')))
  full.why = ''
  full.asked = 0
})
afterEach(() => {
  open.clear()
  vi.useRealTimers()
  rmSync(folder, { recursive: true, force: true })
})

function setup(settings = {}, project = 'project') {
  const node = (id: string, parent: string | null, depth: number, more = {}) =>
    ({
      id,
      parent,
      name: id,
      agent: 'claude',
      model: '',
      state: 'Idle',
      line: '',
      start: 0,
      depth,
      messages: [],
      ...more
    }) as unknown as Chat
  const boss = node('Web', 'Director', 1, { kept: true, interactive: true })
  const view = {
    available: ['claude'],
    folder: join(folder, project),
    dataPath: join(folder, 'data'),
    settings,
    roles: { director: '', manager: '' },
    board: { run: 'r', nodes: [node('Director', null, 0), boss], areas: [] }
  } as unknown as View
  execFileSync('mkdir', ['-p', view.folder])
  const launched: string[] = []
  const clients = new Map(
    ['Web', 'Director'].map((id) => [id, { token: id, finish: async () => true }])
  )
  const team = workers(
    view,
    () => undefined,
    clients as never,
    (n, text) => {
      launched.push(`${n.name}: ${text}`)
      n.state = 'Working'
    },
    () => undefined,
    () => false,
    () => undefined
  )
  const start = (name: string, ...more: string[]) =>
    team.route(boss, 'worker-start', flags(['--task-title', name, '--spec', `do ${name}`, ...more]))
  const of = (name: string) => view.board.nodes.find((n) => n.name === name)!
  return { view, team, start, launched, of }
}
it('whoever starts one sees the row it is on, as it stands, in one line; without a row nothing', async () => {
  const { start, view } = setup()
  const row = (text: string, progress?: string) => ({
    id: text,
    text,
    state: 'open' as const,
    progress,
    revision: 0
  })
  view.board.areas.push({
    id: 'a',
    name: 'Web',
    manager: 'Web',
    checks: [row('Payment page', 'Waiting for the colours'), row('Footer')]
  })
  expect(await start('Pay', '--item', 'payment page', '--reads', 'yes')).toMatchObject({
    row: 'Checklist: “Payment page” (doing: “Waiting for the colours”)'
  })
  expect(await start('Look', '--reads', 'yes')).not.toHaveProperty('row')
})

it('starts an older model named for a helper and keeps the Settings model for the next helper', async () => {
  const s = setup({ helper: { agent: 'claude', model: 'claude-sonnet-4-5', exact: true } })
  const result = await s.start('One', '--reads', 'yes', '--model', 'claude-opus-5-5')
  expect(result).toMatchObject({ model: 'Opus 5.5' })
  expect(result).not.toHaveProperty('moved')
  await s.start('Two', '--reads', 'yes')
  expect([s.of('One').model, s.of('Two').model]).toEqual(['claude-opus-5-5', 'claude-sonnet-4-5'])
})

it('starts a manager on the model of its parent, unchanged, when none is named or set', async () => {
  const s = setup()
  const director = s.view.board.nodes[0]
  director.model = 'claude-haiku-5-5'
  const result = await s.team.route(
    director,
    'manager-start',
    flags(['--name', 'Research', '--spec', 'Read the notes', '--effort', 'unsupported'])
  )
  expect(s.of('Research').model).toBe('claude-haiku-5-5')
  expect(s.of('Research').effort).toBeUndefined()
  expect(result).not.toHaveProperty('moved')
})

it('refuses a full disk once, even with older automatic settings', async () => {
  const s = setup({ team: 'automatic', atMost: 1, keep: 50 })
  full.why = 'Disk is full.'
  await expect(s.start('One', '--reads', 'yes')).rejects.toThrow('Disk is full.')
  expect(saveBoard(s.view.board).nodes.map((n) => n.name)).toEqual(['Director', 'Web'])
  full.why = ''
  s.team.tick()
  expect(s.launched).toEqual([])
  expect(full.asked).toBe(1)
})

it('a git project: no copy, the answer is there at once, and two may start at once', async () => {
  const s = setup()
  const at = s.view.folder
  git(at, 'init', '-q', '-b', 'main')
  writeFileSync(join(at, 'a.txt'), '1')
  git(at, 'add', '.')
  git(at, 'commit', '-qm', 'one')
  await Promise.all([s.start('Ana', '--files', 'a.txt'), s.start('Ben', '--files', 'a.txt')])
  expect(s.launched).toHaveLength(2)
  expect([s.of('Ana').folder, s.of('Ben').folder]).toEqual([at, at])
  expect(s.of('Ana').task!.copy).toBeUndefined()
  expect(s.launched[0]).toBe(
    'Ana: do Ana\n\nWhen it is finished: send your whole result to the agent who started you with SendMessage, if you have that tool; then director orchestration worker-done --result "what you did and found"'
  )
  expect(git(at, 'worktree', 'list').trim().split('\n')).toHaveLength(1)
})

it('keeps an older assignment paused until it is continued', async () => {
  const s = setup()
  await s.start('Old', '--reads', 'yes')
  const n = s.of('Old')
  n.task!.waits = { for: 'room', since: 1 }
  n.task!.wish!.spec = 'Original assignment'
  n.first = n.outgoing = undefined
  rest(s.view)
  expect([n.state, n.held, n.line]).toEqual(['Paused', true, 'Not started before the app closed'])
  expect(paused(s.view.board.nodes)).not.toContain(n)
  expect(toTask(n, 'And hurry', 'You')).toBe(true)
  const launch = vi.fn()
  expect(resume(n, { launch })).toBe(true)
  expect(launch).toHaveBeenCalledWith(n, '', true)
  expect(n.deferred?.text).toBe('Original assignment\n\nAnd hurry')
  expect(n.deferred?.returning).toBe(false)
})

it("the person's helper program with no model picked starts on that program's own default", async () => {
  const s = setup({ helper: { agent: 'codex' } })
  s.view.available.push('codex')
  // Found on a clean computer: a Claude manager, told to leave the program out, was refused ten
  // times ("Specify --model") and did the work alone.
  await s.start('One', '--reads', 'yes')
  expect(s.of('One')).toMatchObject({ agent: 'codex', model: '', parent: 'Web' })
  expect(s.launched).toEqual([expect.stringMatching(/^One: do One/)])
  // An agent that switches the program itself still names the model.
  await expect(s.start('Two', '--agent', 'codex', '--reads', 'yes')).rejects.toThrow(
    'Specify --model when changing providers.'
  )
})

it('managers and helpers open in a terminal like the Director', async () => {
  for (const [settings, terminal] of [
    [{}, true],
    [{ realTerminal: false }, false]
  ] as const) {
    open.clear()
    const { team, view } = setup(settings)
    await team.route(
      view.board.nodes[1],
      'worker-start',
      flags(['--task-title', 'Pond', '--spec', 'Fill it', '--reads', 'yes', '--model', 'haiku'])
    )
    expect(view.board.nodes.at(-1)!.interactive).toBe(terminal)
  }
})

it('submits all ten workers without consulting memory', async () => {
  const s = setup()
  await Promise.all(Array.from({ length: 10 }, (_, i) => s.start(`Worker ${i}`)))
  expect(s.launched).toHaveLength(10)
  expect(s.view.board.nodes.slice(2).every((n) => !n.manualStart)).toBe(true)
})
