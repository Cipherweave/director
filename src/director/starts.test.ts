import { execFileSync } from 'node:child_process'
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

const full = vi.hoisted(() => ({ why: '', asked: 0 }))
vi.mock('./capacity', () => {
  class CapacityError extends Error {}
  return {
    CapacityError,
    releaseSlot: () => undefined,
    checkStart: async () => {
      full.asked++
      if (full.why) {
        throw new CapacityError(full.why)
      }
      return { memory: 1, slot: 1 }
    }
  }
})
import { open, waiting } from './starts'
import { workers } from './workers'
import { flags } from './commands'
import { saveBoard, type Chat, type View } from './shared'
import { efforts } from './model-choices'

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
    board: { run: 'r', nodes: [node('Director', null, 0), boss], areas: [] }
  } as unknown as View
  execFileSync('mkdir', ['-p', view.folder])
  const launched: string[] = []
  const clients = new Map(
    ['Web', 'Director'].map((id) => [id, { token: id, finish: async () => true }])
  )
  const told: string[] = []
  const team = workers(
    view,
    () => undefined,
    clients as never,
    (n, text) => {
      launched.push(`${n.name}: ${text}`)
      n.state = 'Working'
    },
    () => ({ queued: false }),
    () => undefined,
    () => false,
    () => undefined,
    {
      tell: (n: Chat, t: string) => void told.push(`${n.name} ${t}`),
      ask: () => undefined,
      tick: () => undefined
    }
  )
  const start = (name: string, ...more: string[]) =>
    team.route(
      boss,
      'worker-start',
      flags(['--task-title', name, '--spec', `do ${name}`, ...more])
    ) as Promise<{ waiting?: string }>
  const of = (name: string) => view.board.nodes.find((n) => n.name === name)!
  return { view, team, start, launched, told, of }
}
/** Lets the queue take its next look. */
async function later(team: ReturnType<typeof setup>['team'], ms = 11000) {
  vi.setSystemTime(Date.now() + ms)
  team.tick()
  await new Promise((done) => setImmediate(done))
  await new Promise((done) => setTimeout(done, 60))
}
const clock = () => vi.useFakeTimers({ toFake: ['Date'] })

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

it('an older Opus or Sonnet named by habit starts as the newest one and says so; an exact one stays', async () => {
  const s = setup({ helper: { agent: 'claude', model: 'claude-sonnet-4-5', exact: true } })
  const moved = await s.start('One', '--reads', 'yes', '--model', 'claude-opus-5-5')
  expect(moved).toMatchObject({
    model: 'Opus 5.6',
    moved: expect.stringContaining('Opus 5.5 is an older version')
  })
  await s.start('Two', '--reads', 'yes', '--model', 'claude-opus-4-7', '--exact', 'yes')
  await s.start('Three', '--reads', 'yes')
  await s.start('Four', '--reads', 'yes', '--model', 'claude-haiku-4-5')
  expect(['One', 'Two', 'Three', 'Four'].map((n) => [s.of(n).model, s.of(n).exact])).toEqual([
    ['claude-opus-5-6', undefined],
    ['claude-opus-4-7', true],
    ['claude-sonnet-4-5', true],
    ['claude-haiku-4-5', undefined]
  ])
})

it.each([
  { label: 'inherited Haiku', model: 'claude-haiku-5-5', promoted: true },
  { label: 'inherited exact Haiku', model: 'claude-haiku-5-5', exact: true, promoted: true },
  { label: 'inherited older Haiku', model: 'claude-haiku-4-5', promoted: true },
  { label: 'named Haiku', model: 'claude-haiku-5-5', args: ['--model', 'claude-haiku-5-5'] },
  { label: 'named older Haiku', model: 'claude-haiku-4-5', args: ['--model', 'claude-haiku-4-5'] },
  {
    label: 'Settings Haiku',
    model: 'claude-haiku-5-5',
    preset: { agent: 'claude', model: 'claude-haiku-5-5' }
  },
  { label: 'Settings default', model: 'claude-haiku-5-5', preset: { agent: 'claude', model: '' } },
  { label: 'manual inherited Haiku', model: 'claude-haiku-5-5', manual: true },
  {
    label: 'manual named Haiku',
    model: 'claude-haiku-5-5',
    manual: true,
    args: ['--model', 'claude-haiku-5-5']
  },
  { label: 'helper Haiku', model: 'claude-haiku-5-5', helper: true },
  { label: 'Codex', model: 'gpt-6.2-sol', agent: 'codex' },
  { label: 'Sonnet', model: 'claude-sonnet-5-6' },
  { label: 'Opus', model: 'claude-opus-5-6' },
  { label: 'Fable', model: 'claude-fable-5-2' },
  { label: 'default', model: '' },
  { label: 'manual default', model: '', manual: true }
])('manager model selection: $label', async (c) => {
  const s = setup(c.preset ? { manager: c.preset } : {})
  const director = s.view.board.nodes[0]
  Object.assign(director, {
    agent: c.agent || 'claude',
    model: c.model,
    exact: c.exact,
    effort: 'high'
  })
  s.view.available = ['claude', 'codex']
  const command = flags([
    '--name',
    'Choice',
    '--spec',
    'Research',
    '--reads',
    'yes',
    ...(c.args || [])
  ])
  // No token makes this the same path as a start by hand.
  const result = c.manual
    ? await s.team.start(director, {
        action: 'manager',
        name: 'Choice',
        text: 'Research',
        agent: director.agent,
        ...(c.args && { model: c.args[1] })
      })
    : await s.team.route(
        c.helper ? s.of('Web') : director,
        c.helper ? 'worker-start' : 'manager-start',
        command
      )
  const child = s.of('Choice')
  expect(child.model).toBe(c.promoted ? 'claude-sonnet-5-6' : c.model)
  expect(result).toMatchObject(
    c.promoted
      ? {
          model: 'Sonnet 5.6',
          moved: `${c.model === 'claude-haiku-4-5' ? 'Haiku 4.5' : 'Haiku 5.5'} was inherited for a manager, so this runs Sonnet 5.6. Name --model to choose a different one.`
        }
      : {}
  )
  if (!c.promoted) {
    expect(result).not.toHaveProperty('moved')
  }
  if (c.promoted) {
    expect(child.exact).toBeUndefined()
    expect(child.effort).toBe('high')
    expect(efforts(child.model, child.agent)).toContain(child.effort)
  }
})

it('keeps a manual empty model and filters unsupported effort for an inherited Sonnet manager', async () => {
  const s = setup()
  const director = s.view.board.nodes[0]
  Object.assign(director, { model: 'claude-haiku-5-5', effort: 'unsupported' })
  await s.team.start(director, {
    action: 'manager',
    name: 'Default',
    text: 'Research',
    agent: 'claude',
    model: ''
  })
  expect(s.of('Default').model).toBe('')
  const result = await s.team.route(
    director,
    'manager-start',
    flags(['--name', 'Sonnet', '--spec', 'Research', '--effort', 'unsupported'])
  )
  expect(s.of('Sonnet').model).toBe('claude-sonnet-5-6')
  expect(s.of('Sonnet').effort).toBeUndefined()
  expect(result).not.toHaveProperty('effort')
})

it('no room: it waits in the order it came, and starts by itself', async () => {
  clock()
  const s = setup()
  full.why = 'Memory is full.'
  expect((await s.start('One', '--reads', 'yes')).waiting).toBe(
    'Waiting for room, 1 of 1. Memory is full.'
  )
  expect((await s.start('Two', '--reads', 'yes')).waiting).toMatch(/2 of 2/)
  expect(s.launched).toEqual([])
  full.why = ''
  await later(s.team)
  expect(s.launched).toHaveLength(1)
  expect(s.launched[0]).toMatch(/^One: do One\n\nYou can take your own git worktree/)
  await later(s.team)
  expect(s.launched).toHaveLength(2)
  expect(waiting(s.view)).toEqual([])
})

it('only told, or off: a start without room is refused as before', async () => {
  const s = setup({ team: 'tell' })
  full.why = 'Memory is full.'
  await expect(s.start('One', '--reads', 'yes')).rejects.toThrow('Memory is full.')
  expect(s.view.board.nodes).toHaveLength(2)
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
  expect(s.launched[0]).toContain('your own git worktree if you need one')
  const told = s.launched[0]
  expect(told).toMatch(
    /Commit your work there on a branch and remove that worktree, both before you/
  )
  expect(told).toMatch(/Leave everything the task names or asks for/)
  // The clean-up stands before the command that hands in: after it nobody reads on.
  expect(told).toMatch(/both before you hand in\.[^]*When it is finished/)
  expect(git(at, 'worktree', 'list').trim().split('\n')).toHaveLength(1)
})

it('words for one that waits go in with its task', async () => {
  const s = setup()
  full.why = 'Full.'
  await s.start('One', '--reads', 'yes')
  const { toTask } = await import('./starts')
  expect(toTask(s.of('One'), 'and be quick', 'You')).toBe(true)
  expect(s.of('One').task!.wish!.spec).toMatch(/and be quick$/)
})

it('two tabs sweeping together admit only the oldest waiting task', async () => {
  clock()
  const a = setup()
  const b = setup({}, 'other')
  full.why = 'Memory is full.'
  await b.start('Old', '--reads', 'yes')
  vi.setSystemTime(Date.now() + 50)
  await a.start('New', '--reads', 'yes')
  full.why = ''
  vi.setSystemTime(Date.now() + 60000)
  a.team.tick()
  b.team.tick()
  await new Promise((done) => setImmediate(done))
  expect([a.launched.length, b.launched.length]).toEqual([0, 1])
  await later(a.team)
  expect([a.launched.length, b.launched.length]).toEqual([1, 1])
})

it('saves process-queued assignments back into admission and starts each once after reopening', async () => {
  clock()
  const s = setup()
  for (const name of ['One', 'Two', 'Three']) {
    await s.start(name, '--reads', 'yes')
    const n = s.of(name)
    n.coming = 'queued'
    n.deferred = { text: n.task!.wish!.spec, returning: false, files: [] }
  }
  const saved = JSON.parse(JSON.stringify(saveBoard(s.view.board)))
  expect(saved.nodes.slice(2).map((n: Chat) => [n.name, n.task?.waits?.for])).toEqual([
    ['One', 'room'],
    ['Two', 'room'],
    ['Three', 'room']
  ])
  expect(s.view.board.nodes.slice(2).every((n) => !n.task?.waits)).toBe(true)
  open.delete(s.view)
  const next = setup()
  next.view.board = saved
  full.why = 'Memory is full.'
  await later(next.team)
  expect(next.launched).toEqual([])
  expect(waiting(next.view).map((n) => n.name)).toEqual(['One', 'Two', 'Three'])
  full.why = ''
  for (let i = 0; i < 4; i++) await later(next.team)
  expect(next.launched.map((text) => text.split(':')[0])).toEqual(['One', 'Two', 'Three'])
  expect(waiting(next.view)).toEqual([])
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
