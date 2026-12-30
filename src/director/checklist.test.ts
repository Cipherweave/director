import * as finish from './manager-finish'
import { describe, expect, it } from 'vitest'
import { checklist } from './checklist'
import { checklistContext } from './checklist-context'
import { matching } from './item-words'
import { itemWords } from '../shared/agent-map/layers'
import { areaAtWork, itemMark } from './item-state'
import { flags } from './commands'
import { mapBoard } from './board'
import type { MapCheck } from '../shared/agent-map/types'
import { phoneView } from './phone-view'
import type { Board, Chat, View } from './shared'

const node = (id: string, parent: string | null, extra: Partial<Chat> = {}) =>
  ({
    id,
    parent,
    name: id,
    agent: 'claude',
    model: '',
    state: 'Idle',
    line: '',
    start: 0,
    depth: parent ? (parent === 'Director' ? 1 : 2) : 0,
    messages: [],
    ...extra
  }) as Chat
const item = (text: string, extra: Partial<MapCheck> = {}): MapCheck => ({
  id: text,
  text,
  state: 'open',
  revision: 0,
  ...extra
})
function setup(manager: Partial<Chat> = {}, checks: MapCheck[] = []) {
  const d = node('Director', null)
  const m = node('Prices', 'Director', { kept: true, ...manager })
  const board = {
    run: 'r',
    nodes: [d, m],
    areas: [{ id: 'a', name: 'Prices', manager: 'Prices', checks }]
  } as Board
  const run = (n: Chat, line: string) =>
    checklist(board, n, flags((line.match(/"[^"]*"|\S+/g) ?? []).map((w) => w.replaceAll('"', ''))))
  return { d, m, board, area: board.areas[0], run }
}

describe('every state of an agent against every state of an item', () => {
  const states: [Partial<Chat>, boolean][] = [
    [{ state: 'Working' }, true],
    [{ state: 'Waiting', outgoing: { text: 'x', from: 'You' } }, true],
    [{ state: 'Paused', reloading: 'Starting' }, true],
    [{ state: 'Idle' }, false],
    [{ state: 'Starting' }, false],
    [{ state: 'Waiting for you', question: true }, false],
    [{ state: 'Waiting', outgoing: { text: 'x', from: 'You', failed: true } }, false],
    [{ state: 'Paused' }, false],
    [{ state: 'Paused', held: true }, false],
    [{ state: 'Failed' }, false],
    [{ state: 'Connection lost' }, false],
    [{ state: 'Stopped' }, false],
    [{ state: 'Done' }, false],
    [{ state: 'Working', archived: true }, false],
    [{ state: 'Working', closing: true }, false]
  ]
  it.each(states)('%j: at work is %s', (state, works) => {
    for (const [check, mark] of [
      [item('x'), 'open'],
      [item('x', { ready: true }), 'ready'],
      [item('x', { state: 'doing' }), works ? 'doing' : 'started'],
      [item('x', { state: 'doing', paused: true }), 'started'],
      [item('x', { state: 'done' }), 'done']
    ] as const) {
      const { board, area } = setup(state, [check])
      expect(itemMark(board, area, check)).toBe(mark)
      expect(areaAtWork(board, area)).toBe(mark === 'doing')
      const shown = mapBoard(board, 1).areas[0]
      expect([shown.working, shown.checks[0].mark]).toEqual([mark === 'doing', mark])
    }
  })
  it('spins a heading only for a row of its own section', () => {
    const { board, area, m } = setup({ state: 'Working' }, [item('x', { state: 'doing' })])
    const other = { id: 'b', name: 'Marks', manager: m.id, checks: [item('y')] }
    board.areas.push(other)
    m.workingItem = 'x'
    expect([areaAtWork(board, area), areaAtWork(board, other)]).toEqual([true, false])
    expect(mapBoard(board, 1).areas.map((a) => a.working)).toEqual([true, false])
  })
  it('keeps the items of a section with whoever manages it now', () => {
    const { board, area, m } = setup({}, [item('x', { state: 'doing', assignee: 'Prices' })])
    m.archived = true
    board.nodes.push(node('New', 'Director', { state: 'Working' }))
    area.manager = 'New'
    expect(itemMark(board, area, area.checks[0])).toBe('doing')
  })
})

it('keeps change replies short even when the row lists 100 former helpers', () => {
  const given = Array.from({ length: 100 }, (_, i) => `former-helper-${i}`)
  const people = Object.fromEntries(given.map((id) => [id, { on: false, name: id }]))
  const row = item('Audit', { given, people })
  const { m, run } = setup({}, [row])

  const result = JSON.stringify(run(m, '--doing Audit --progress "Checking"'))
  expect(result.length).toBeLessThan(1000)
  expect(JSON.parse(result)).toMatchObject({
    id: 'Audit',
    text: 'Audit',
    state: 'doing',
    revision: row.revision,
    started: expect.any(Number),
    progress: 'Checking'
  })
  expect(JSON.parse(result)).not.toHaveProperty('given')
  expect(JSON.parse(result)).not.toHaveProperty('people')
  expect(run(m, '--json')).toMatchObject([{ checks: [{ given, people }] }])
  expect(row.given).toBe(given)
  expect(row.people).toBe(people)
})

describe('marking by words', () => {
  const list = [
    item('Late quotes never replace newer ones'),
    item('Replay the market open'),
    item('Open the doors')
  ]
  it('finds the one item that is meant', () => {
    expect(matching(list, 'late quotes').text).toBe(list[0].text)
    expect(matching(list, 'REPLAY the market  open!').text).toBe(list[1].text)
    expect(matching(list, 'replay of the open market').text).toBe(list[1].text)
    expect(() => matching(list, 'something else')).toThrow(/Open items: "Late quotes/)
    expect(() => matching([], 'x')).toThrow(/Add it/)
  })
  it('takes the id of a row, as its own list shows it, and no id of another section', () => {
    const { m, d, board, run } = setup({}, [item('Import the prices', { id: 'c5b4aba1-d4ba' })])
    board.areas.push({
      id: 'b',
      name: 'Shop',
      manager: 'Shop',
      checks: [item('Sell', { id: '02bd' })]
    })
    expect(run(m, '--doing "c5b4aba1-d4ba" --progress "Half of it"')).toMatchObject({
      text: 'Import the prices',
      progress: 'Half of it'
    })
    expect(() => run(m, '--doing "02bd"')).toThrow()
    expect(run(d, '--done "02bd" --proof "Seen"')).toMatchObject({ text: 'Sell' })
  })
  it('marks several at once, needs no revision, and never takes another section', () => {
    const { board, area, m, d, run } = setup(
      { state: 'Working' },
      list.map((c) => ({ ...c }))
    )
    board.areas.push({ id: 'b', name: 'Notes', checks: [item('Late quotes in the notes')] })
    run(m, '--doing "late quotes"')
    run(m, '--doing "replay" --progress "Reading"')
    expect(area.checks.map((c) => c.state)).toEqual(['doing', 'doing', 'open'])
    expect(board.areas[1].checks[0].state).toBe('open')
    run(m, '--ready "replay" --in v2 --proof "Focused test passed"')
    expect(area.checks[1]).toMatchObject({
      state: 'open',
      ready: true
    })
    run(m, '--done "replay" --proof "Ran it"')
    expect(area.checks[1]).toMatchObject({ state: 'done', ready: undefined, proof: 'Ran it' })
    // Said twice is fine, and the Director may mean any section.
    run(m, '--done "Replay the market open" --proof "Ran it"')
    run(d, '--doing "late quotes never"')
    expect(area.checks[0].state).toBe('doing')
  })
  it('moves a section to another manager, with everything in it, only for the Director', () => {
    const { board, area, m, d, run } = setup({}, [item('x', { state: 'doing' })])
    board.nodes.push(node('Other', 'Director', { kept: true, state: 'Working' }))
    board.areas.push({ id: 'c', name: 'Other', manager: 'Other', checks: [] })
    expect(() => run(m, '--area Prices --manager Other')).toThrow(/Only the Director/)
    run(d, '--area Prices --manager Other')
    expect([area.manager, board.areas.length, itemMark(board, area, area.checks[0])]).toEqual([
      'Other',
      1,
      'doing'
    ])
  })
})

describe('the box shows what is really happening', () => {
  it('of the items a working helper holds, spins only the one it is on', () => {
    const a = item('Windows mode', { state: 'doing', assignee: 'h' })
    const b = item('Opens on every tablet', { state: 'doing', assignee: 'h', given: ['h'] })
    const { board, area } = setup({ state: 'Idle' }, [a, b])
    board.nodes.push(node('h', 'Prices', { state: 'Working' }))
    expect([itemMark(board, area, a), itemMark(board, area, b)]).toEqual(['doing', 'started'])
    board.nodes.find((n) => n.id === 'h')!.state = 'Idle'
    expect([itemMark(board, area, a), itemMark(board, area, b)]).toEqual(['started', 'started'])
  })
})

describe('work that stopped says so', () => {
  it.each([
    ['Failed', 'failed'],
    ['Connection lost', 'lost its connection'],
    ['Stopped', 'was stopped'],
    ['Waiting for you', 'waits for an answer']
  ])('a helper in %s: its item reads stopped, with the reason', (state, words) => {
    const a = item('Windows mode', { state: 'doing', assignee: 'h', given: ['h'] })
    const { board } = setup({ state: 'Idle' }, [a])
    board.nodes.push(node('h', 'Prices', { state: state as Chat['state'] }))
    const shown = mapBoard(board, 1).areas[0].checks[0]
    expect(shown.mark).toBe('started')
    expect(shown.stopped).toContain(words)
  })
})

describe('an item that waits shows who it waits for', () => {
  const mark = (waits: string, extra: Partial<MapCheck> = {}) => {
    const s = setup({}, [item('x', { state: 'doing', waits, ...extra })])
    s.board.nodes.push(node('Parent manager', 'Director', { kept: true }))
    return { s, mark: itemMark(s.board, s.area, s.area.checks[0]) }
  }
  it('a wait for the person is a question for them, with its words', () => {
    for (const w of [
      "Director: Sam's OK to publish (then: add secret)",
      'Sam: one admin click so Windows lets the other computer in',
      'the person must decide'
    ]) {
      const { s, mark: m } = mark(w)
      expect(m, w).toBe('asks')
      expect(itemWords(m, { ...s.area.checks[0] })).toContain(w)
    }
  })
  it('a wait for another agent is neither work nor a question', () => {
    const { s, mark: m } = mark('Parent manager: enable the flag first')
    expect(m).toBe('started')
    expect(itemWords(m, s.area.checks[0])).toContain('Parent manager: enable')
  })
  it('a wait for the install is no status of its own: the mark comes from who works', () => {
    const { s, mark: m } = mark('install in the next build')
    s.m.state = 'Idle'
    expect(m).not.toBe('asks')
    expect(itemMark(s.board, s.area, s.area.checks[0])).toBe('started')
  })
})

it('returns only the manager’s open rows and limits tool updates to once per ten minutes', () => {
  const { board, d, m } = setup({}, [
    item('Look at prices', { progress: 'first line\nsecond line' }),
    item('Finished', { state: 'done' }),
    item('Check the graph', { ready: true, progress: 'X'.repeat(1000) })
  ])
  board.areas.push({
    id: 'b',
    name: 'Other',
    manager: d.id,
    checks: [item('Private to another manager')]
  })
  const prompt = '{"hook_event_name":"UserPromptSubmit"}'
  const tool = '{"hook_event_name":"PostToolUse"}'
  const context = checklistContext(board, m, prompt)
  expect(context).toBe(
    'This is your own checklist, as the person sees it in the app now. Keeping it true is part of your job.\n' +
      'Not started | Look at prices | Look at prices | first line second line\n' +
      'Ready | Check the graph | Check the graph | ' +
      'X'.repeat(499) +
      '…'
  )
  expect(checklistContext(board, d, prompt)).toBeUndefined()
  expect(checklistContext(board, m, '{')).toBeUndefined()
  expect(checklistContext(board, m, '{"hook_event_name":"Stop"}')).toBeUndefined()
  expect(
    checklistContext(board, m, '{"hook_event_name":"PostToolUse","agent_id":"helper"}')
  ).toBeUndefined()
  expect(checklistContext(board, m, tool, 0)).toBeDefined()
  expect(checklistContext(board, m, tool, 599_999)).toBeUndefined()
  expect(checklistContext(board, m, prompt)).toBeDefined()
  expect(checklistContext(board, m, tool, 600_000)).toBeDefined()
})

it('returns bounded context for Codex events with a turn ID', () => {
  const { board, m } = setup({ agent: 'codex' }, [
    item('Check the graph', { progress: '🧪'.repeat(1000) })
  ])
  const raw = '{"hook_event_name":"UserPromptSubmit","turn_id":"turn"}'
  const text = checklistContext(board, m, raw)
  expect(text).toContain('Not started | Check the graph | Check the graph |')
  expect(text?.endsWith('…')).toBe(true)
  expect(Buffer.byteLength(text!)).toBeLessThanOrEqual(2500)
  expect(checklistContext(board, m, '{"hook_event_name":"UserPromptSubmit"}')).toBeUndefined()
})

it.each(['doing', 'started'])('refuses --%s on a done row', (verb) => {
  const row = item('Audit', { state: 'done' })
  const { m, run } = setup({}, [row])
  expect(() => run(m, `--${verb} Audit`)).toThrow(
    'This row is done. Add a new row for the new part.'
  )
  expect(row.state).toBe('done')
})

it('keeps the ready square when adding an install wait', () => {
  const row = item('Audit', { ready: true, builtIn: 'version' })
  const { board, area, m, run } = setup({}, [row])
  run(m, '--waits "Director: install" --item Audit')
  expect(row.waits).toBe('Director: install')
  expect(row.builtIn).toBe('version')
  expect(itemMark(board, area, row)).toBe('ready')
})

it('keeps the ready square and names the worker when doing more work', () => {
  const row = item('Audit', { ready: true, builtIn: 'version' })
  const { board, area, m, run } = setup({ state: 'Working' }, [row])
  run(m, '--doing Audit')
  expect(m.workingItem).toBe(row.id)
  expect(row.builtIn).toBe('version')
  expect(itemMark(board, area, row)).toBe('ready')
})

it.each([{ ready: true }, { state: 'done' as const }])(
  'reopens %j only with failure proof',
  (state) => {
    const row = item('Audit', state)
    const { board, area, m, run } = setup({}, [row])
    expect(() => run(m, '--failed Audit --progress "check broke"')).toThrow(
      'Say what is wrong with --proof.'
    )
    run(m, '--failed Audit --proof "check broke"')
    expect(itemMark(board, area, row)).toBe('failed')
    expect(row.failed).toBe('check broke')
  }
)

const stop = (t: ReturnType<typeof setup>, fields = {}, now = Date.now()) =>
  finish.finishHook(t.board, t.m, { hook_event_name: 'Stop', ...fields }, now)

it.each(['claude', 'codex'] as const)('continues %s for its own begun rows', (agent) => {
  const t = setup({ agent }, [
    item('Never begun'),
    item('Doing', { state: 'doing' }),
    item('Started', { started: 0 }),
    item('Ready', { ready: true }),
    item('Failed', { failed: 'a failure' }),
    item('Done', { state: 'done', started: 1 })
  ])
  t.board.areas.push({
    id: 'other',
    name: 'Other',
    manager: t.d.id,
    checks: [item('Other work', { started: 1 })]
  })
  const reason = stop(t, agent === 'codex' ? { turn_id: 'turn' } : {})
  expect(reason).toMatch(/^Begun on your checklist and not finished:/)
  for (const text of ['Doing', 'Started', 'Ready', 'Failed']) expect(reason).toContain(text)
  for (const text of ['Never begun', 'Done', 'Other work']) expect(reason).not.toContain(text)
})

it.each([
  { parent: null },
  { kept: false },
  { observed: true },
  { reloading: 'Starting' },
  { closing: true },
  { state: 'Paused' },
  { state: 'Failed' },
  { question: true }
] as Partial<Chat>[])('allows Stop without an answer for %j', (change) => {
  expect(stop(setup(change, [item('Job', { started: 1 })]))).toBeUndefined()
})

it('ignores subagent stops', () => {
  expect(stop(setup({}, [item('Job', { started: 1 })]), { agent_id: 'helper' })).toBeUndefined()
})

it.each([
  { waits: 'Sam: click' },
  { waits: 'Review: finish checking' },
  { waits: 'until 18:30' },
  { waits: 'program: build' },
  { after: 'Dependency' },
  { question: 'Which build?' },
  { given: ['Builder'] }
])('rests while a ready row waits for %j', (fields) => {
  const now = new Date(2026, 11, 29, 17, 0).getTime()
  const t = setup({}, [item('Job', { ready: true, ...fields }), item('Dependency')])
  t.board.nodes.push(node('Review', t.d.id, { state: 'Working' }))
  t.board.nodes.push(node('Builder', t.m.id, { state: 'Working', workingItem: 'Job' }))
  expect(stop(t, { background_count: 1 }, now)).toBeUndefined()
})

it('continues when the named program is no longer reported', () => {
  expect(stop(setup({}, [item('Job', { ready: true, waits: 'program: build' })]))).toContain('Job')
})

it('rests after three continuations with no tool use or row changes, and resets on new work', () => {
  const row = item('Job', { started: 1 })
  const t = setup({}, [row])
  expect(stop(t)).toBeDefined()
  expect(stop(t, { stop_hook_active: true })).toBeDefined()
  expect(stop(t, { stop_hook_active: true })).toBeDefined()
  expect(stop(t, { stop_hook_active: true })).toBeUndefined()
  // The window gets only the board, as data: what it shows may come from nowhere else.
  const shown = mapBoard(JSON.parse(JSON.stringify(t.board)), 1).nodes[1]
  expect([shown.line, shown.waits]).toEqual(['Stopped with unfinished tasks', 'Unfinished tasks'])
  const phone = phoneView({ board: JSON.parse(JSON.stringify(t.board)) } as View).team[1]
  expect([phone.line, phone.mark]).toEqual(['Stopped with unfinished tasks', 'idle'])
  finish.finishActivity(t.m, 'PostToolUse')
  expect(stop(t, { stop_hook_active: true })).toBeDefined()
  expect(mapBoard(t.board, 1).nodes[1].waits).toBeUndefined()
  expect(stop(t, { stop_hook_active: true })).toBeDefined()
  expect(stop(t, { stop_hook_active: true })).toBeDefined()
  row.revision++
  expect(stop(t, { stop_hook_active: true })).toBeDefined()
})

it('respects interruption until another prompt arrives', () => {
  const t = setup({}, [item('Job', { started: 1 })])
  finish.finishActivity(t.m, 'Interrupt')
  expect(stop(t)).toBeUndefined()
  finish.finishActivity(t.m, 'UserPromptSubmit')
  expect(stop(t)).toBeDefined()
})

it.each(['time', 'dependency', 'helper', 'agent'])('wakes once when a %s wait ends', (kind) => {
  const now = new Date(2026, 11, 29, 18, 29).getTime()
  const job = item('Job', { started: now })
  const dependency = item('Dependency')
  const t = setup({}, [job, dependency])
  const helper = node('Builder', kind === 'helper' ? t.m.id : t.d.id, {
    state: 'Working',
    workingItem: job.id
  })
  t.board.nodes.push(helper)
  if (kind === 'time') job.waits = 'until 18:30'
  if (kind === 'dependency') job.after = dependency.id
  if (kind === 'helper') job.given = [helper.id]
  if (kind === 'agent') job.waits = 'Builder: run the build'
  const sent: string[] = []
  const scan = (at: number) =>
    finish.wakeManagers(
      t.board,
      () => true,
      (_, line) => {
        sent.push(line)
        return true
      },
      at
    )
  scan(now)
  expect(sent).toEqual([])
  dependency.state = 'done'
  helper.state = kind === 'helper' ? 'Done' : 'Idle'
  scan(now + 60_000)
  scan(now + 60_001)
  expect(sent).toEqual([
    `The wait of your row "Job" is over: ${
      {
        time: 'it is 18:30.',
        dependency: 'the row "Dependency" is done.',
        helper: 'your helper Builder has ended.',
        agent: 'Builder is at rest now.'
      }[kind]
    }`
  ])
})

it('waits for an empty prompt, then wakes without typing into an open question', () => {
  const now = new Date(2026, 11, 29, 18, 29).getTime()
  const job = item('Job', { started: now, waits: 'until 18:30' })
  const { board, m } = setup({}, [job])
  let sent = 0
  const send = () => {
    sent++
    return true
  }
  finish.wakeManagers(board, () => true, send, now)
  m.question = true
  finish.wakeManagers(board, () => true, send, now + 60_000)
  m.question = false
  finish.wakeManagers(board, () => false, send, now + 60_001)
  expect(sent).toBe(0)
  finish.wakeManagers(board, () => true, send, now + 60_002)
  expect(sent).toBe(1)
})

it('does not wake an interrupted manager after the dependency finishes', () => {
  const dependency = item('Dependency')
  const t = setup({}, [item('Job', { started: 1, after: dependency.id }), dependency])
  const send = () => {
    throw new Error('must not wake')
  }
  finish.wakeManagers(t.board, () => true, send)
  finish.finishActivity(t.m, 'Interrupt')
  dependency.state = 'done'
  finish.wakeManagers(t.board, () => true, send)
})

it('uses an observed background job ending to wake Claude', () => {
  const t = setup({}, [item('Job', { started: 1, waits: 'program: build' })])
  const job = node('Build', t.m.id, { observed: 'build', helper: 'Process', state: 'Working' })
  t.board.nodes.push(job)
  expect(stop(t, { background_count: 1 })).toBeUndefined()
  const sent: string[] = []
  const scan = () =>
    finish.wakeManagers(
      t.board,
      () => true,
      (_, line) => {
        sent.push(line)
        return true
      }
    )
  scan()
  expect(sent).toEqual([])
  job.state = 'Done'
  scan()
  expect(sent).toEqual(['The wait of your row "Job" is over: the background work has ended.'])
})

it.each(['Director: install', 'Lead: check the build'])(
  'keeps a parent wait across turns for %s',
  (waits) => {
    const t = setup({}, [item('Job', { ready: true, waits })])
    t.d.name = waits.split(':')[0]
    const sent: string[] = []
    const scan = () =>
      finish.wakeManagers(
        t.board,
        () => true,
        (_, line) => {
          sent.push(line)
          return true
        }
      )
    expect(stop(t)).toBeUndefined()
    t.d.state = 'Working'
    scan()
    t.d.state = 'Idle'
    scan()
    expect(sent).toEqual([])
    expect(stop(t)).toBeUndefined()
    t.run(t.m, '--clear-wait Job')
    expect(stop(t)).toContain('Job')
  }
)

it('does not wake the same row again within ten minutes', () => {
  const leaf = item('Dependency')
  const t = setup({}, [item('Job', { started: 1, after: leaf.id }), leaf])
  let sent = 0
  const scan = (now: number) =>
    finish.wakeManagers(
      t.board,
      () => true,
      () => {
        sent++
        return true
      },
      now
    )
  const now = Date.now()
  scan(now)
  leaf.state = 'done'
  scan(now + 1)
  leaf.state = 'open'
  scan(now + 2)
  leaf.state = 'done'
  scan(now + 3)
  expect(sent).toBe(1)
  leaf.state = 'open'
  scan(now + 600_000)
  leaf.state = 'done'
  scan(now + 600_001)
  expect(sent).toBe(2)
})

it.each(['claude', 'codex'] as const)('keeps the %s reply within its budget', (agent) => {
  const t = setup(
    { agent },
    Array.from({ length: 10 }, (_, i) =>
      item('語'.repeat(1000), { id: `job-${i}`, started: 1, progress: 'note'.repeat(400) })
    )
  )
  const reason = stop(t)!
  expect(agent === 'codex' ? Buffer.byteLength(reason) : reason.length).toBeLessThanOrEqual(
    agent === 'codex' ? 2500 : 10_000
  )
  for (const row of t.area.checks) expect(reason).toContain(row.id)
})

it.each([
  '--started Audit',
  '--doing Audit',
  '--waits "Director: install" --item Audit',
  '--after Build --item Audit'
])('keeps the ready square and confirms saving a progress note for %s', (command) => {
  const row = item('Audit', { ready: true, builtIn: 'v2', maker: 'Builder', progress: 'old note' })
  const { board, area, m, run } = setup({}, [row, item('Build')])
  expect(run(m, `${command} --progress "new note"`)).toMatchObject({
    message: expect.stringMatching(/^Still ready\. Note saved\.(?: Director does not hear|$)/)
  })
  expect(row).toMatchObject({
    progress: 'new note',
    saidBy: m.id,
    said: expect.any(Number),
    builtIn: 'v2',
    maker: 'Builder'
  })
  expect(itemMark(board, area, row)).toBe('ready')
})

it('warns when a named peer is already at rest and does not wake without a work transition', () => {
  const row = item('Audit', { ready: true })
  const { board, d, m, run } = setup({}, [row])
  const peer = node('Builder', d.id)
  board.nodes.push(peer)
  expect(run(m, '--waits "Builder: check the build" --item Audit')).toMatchObject({
    message: 'Still ready. Wait saved. Builder is at rest: write to it, nobody else will.'
  })
  const scan = () =>
    finish.wakeManagers(
      board,
      () => true,
      () => {
        throw new Error('Unexpected wake')
      }
    )
  scan()
  scan()
  peer.state = 'Working'
  expect(run(m, '--waits "Builder: check again" --item Audit')).toMatchObject({
    message: 'Still ready. Wait saved.'
  })
})

it('sends one message when two rows finish waiting in the same scan', () => {
  const dependency = item('Build')
  const t = setup({}, [
    item('Audit', { started: 1, after: dependency.id }),
    item('Publish', { started: 1, after: dependency.id }),
    dependency
  ])
  const messages: string[] = []
  const scan = () =>
    finish.wakeManagers(
      t.board,
      () => true,
      (_, line) => {
        messages.push(line)
        return true
      }
    )
  scan()
  dependency.state = 'done'
  scan()
  scan()
  expect(messages).toEqual([
    'The wait of your row "Audit" is over: the row "Build" is done.\nThe wait of your row "Publish" is over: the row "Build" is done.'
  ])
})

it('says that the one above does not hear of a wait, and how a Claude manager asks', () => {
  const { m, run } = setup({}, [item('Shop', { started: 1 })])
  const wait = '--waits "Director: which colour" --item Shop'
  expect(run(m, wait)).toMatchObject({
    waits: 'Director: which colour',
    message: 'Director does not hear of this wait from the app: ask with SendMessage now.'
  })
  m.agent = 'codex'
  expect(run(m, wait)).toMatchObject({
    message: 'Director does not hear of this wait from the app.'
  })
})

describe('a wait that a manager gives itself is only a question', () => {
  const wait = '--waits "Director: go on with the rest" --item Shop'
  const begun = () => setup({}, [item('Shop', { started: 1 })])

  it('keeps the row unfinished, says so once, and then rests', () => {
    const t = begun()
    t.run(t.m, wait)
    const reason = stop(t)!
    expect(reason).toContain('Shop')
    expect(reason).toContain('You set the wait "Director: go on with the rest" yourself')
    expect(reason).toContain('--clear-wait')
    expect(stop(t, { stop_hook_active: true })).toBeUndefined()
    // Said again in other words, or taken away and set anew: still the same row, no circle.
    for (const words of ['go on?', 'may I go on']) {
      t.run(t.m, '--clear-wait Shop')
      t.run(t.m, `--waits "Director: ${words}" --item Shop`)
      finish.finishActivity(t.m, 'PostToolUse')
      expect(stop(t, { stop_hook_active: true })).toBeUndefined()
    }
    // A new message from somebody: once more, and rest again.
    finish.finishActivity(t.m, 'UserPromptSubmit', 'something else')
    expect(stop(t)).toBeDefined()
    expect(stop(t, { stop_hook_active: true })).toBeUndefined()
  })

  it('counts for a question to the person too', () => {
    const t = begun()
    t.run(t.m, '--waits "Sam: may I go on" --item Shop')
    expect(stop(t)).toContain('yourself')
  })

  it('holds at once when the one above set it, also over a wait of its own', () => {
    const t = begun()
    t.run(t.m, wait)
    t.run(t.d, wait)
    expect(stop(t)).toBeUndefined()
  })

  it('is never laid to a manager when its helper set it, and its words end nothing', () => {
    const t = begun()
    const helper = node('Builder', t.m.id)
    t.board.nodes.push(helper)
    Object.assign(t.area.checks[0], { waits: 'Sam: may I go on', waitsBy: helper.id })
    expect(stop(t)).toBeUndefined()
    Object.assign(t.area.checks[0], { waits: 'Sam: go on" yourself. $& $\' now', waitsBy: t.m.id })
    expect(stop(t)).toContain(`You set the wait "Sam: go on' yourself. $& $' now" yourself.`)
  })

  it('leaves real causes and finished work alone', () => {
    const now = new Date(2026, 11, 29, 17, 0).getTime()
    for (const [words, fields] of [
      ['until 18:30', {}],
      ['program: build', {}],
      ['Director: look and tick off', { ready: true }]
    ] as const) {
      const t = setup({}, [item('Shop', { started: 1, ...fields })])
      t.run(t.m, `--waits "${words}" --item Shop`)
      expect(stop(t, { background_count: 1 }, now), words).toBeUndefined()
    }
  })

  it('goes on with other begun rows while it asks about one', () => {
    const t = setup({}, [item('Shop', { started: 1 }), item('Bakery', { started: 1 })])
    t.run(t.m, wait)
    expect(stop(t)).toContain('Bakery')
    const again = stop(t, { stop_hook_active: true })!
    expect(again).toContain('Bakery')
    expect(again).not.toContain('Shop')
  })

  it('stays within the space of a Codex reply', () => {
    const t = setup(
      { agent: 'codex' },
      Array.from({ length: 20 }, (_, i) =>
        item(`Shop ${i} `.repeat(20), {
          id: `shop-${i}`,
          started: 1,
          waits: 'Director: ' + 'ü'.repeat(200),
          waitsBy: 'Prices'
        })
      )
    )
    const reason = stop(t, { turn_id: 'turn' })!
    expect(Buffer.byteLength(reason)).toBeLessThanOrEqual(2500)
    expect(reason).toContain('--clear-wait')
  })

  it('reads as a question on the map and on the phone, without a sign of its own', () => {
    const t = begun()
    t.run(t.m, wait)
    let shown = mapBoard(t.board, 1)
    expect(shown.nodes[1].waits).toBe('Asks Director')
    let row = shown.areas[0].checks[0]
    expect([row.mark, itemWords(row.mark, row)]).toEqual([
      'started',
      'Started. Asks: Director: go on with the rest'
    ])
    expect(phoneView({ board: t.board } as View).list[0].items[0].reason).toBe(
      'Asks: Director: go on with the rest'
    )
    t.run(t.d, wait)
    shown = mapBoard(t.board, 1)
    expect(shown.nodes[1].waits).toBe('Waits for Director')
    row = shown.areas[0].checks[0]
    expect(itemWords(row.mark, row)).toBe('Started. Waiting: Director: go on with the rest')
    t.run(t.m, '--waits "Sam: may I go on" --item Shop')
    shown = mapBoard(t.board, 1)
    expect(shown.nodes[1].waits).toBe('Asks you')
    row = shown.areas[0].checks[0]
    expect(itemWords(row.mark, row)).toBe('Asks you: Sam: may I go on')
  })
})
