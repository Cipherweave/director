import { execFileSync } from 'node:child_process'
import {
  appendFileSync,
  existsSync,
  mkdirSync,
  renameSync,
  rmdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { putBack } from '../../config/agent-map/old-rows-back.mjs'
import { nativeEvents } from './native'
import {
  backOnBoard,
  clearing,
  closeOld,
  forgetEvents,
  movable,
  moveOld,
  oldFile,
  openOld,
  openOldNow,
  safetyCopy
} from './old-rows'
import { workingHelpers } from './reload-wait'
import { apply, changes, copyOf } from './state-changes'
import { journal } from './state-journal'
import type { Chat, View } from './shared'

const HOUR = 3_600_000
let dir: string
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'old-rows-'))
})
afterEach(() => {
  vi.useRealTimers()
  rmSync(dir, { recursive: true, force: true })
})
const id = () => randomUUID()
const agent = (more: Partial<Chat> = {}) =>
  ({
    id: id(),
    name: 'Agent',
    agent: 'claude',
    model: 'm',
    state: 'Idle',
    line: '',
    parent: null,
    depth: 0,
    start: Date.now() - 9 * HOUR,
    messages: [{ from: 'You', text: 'words' }],
    ...more
  }) as Chat
const ended = (parent: Chat, more: Partial<Chat> = {}) =>
  agent({
    parent: parent.id,
    depth: parent.depth + 1,
    helper: 'Process',
    observed: `k-${Math.random()}`,
    archived: true,
    state: 'Done',
    end: Date.now() - 2 * HOUR,
    messages: [],
    ...more
  })
/** Two real agents, each with old commands, sub agents and their commands between them. */
function board(count = 300) {
  const [top, two] = [agent(), agent()]
  two.parent = top.id
  const nodes = [top]
  for (let i = 0; i < count; i++) {
    if (i === 100) {
      nodes.push(two)
    }
    const sub = ended(i % 2 && i > 100 ? two : top, { helper: 'Provider' })
    nodes.push(sub)
    if (i % 3 === 0) {
      nodes.push(ended(sub, { helper: 'Worker' }))
    }
  }
  return {
    top,
    two,
    view: { folder: '/x', board: { run: id(), nodes, areas: [] } } as unknown as View
  }
}
const viewOf = (nodes: Chat[]) =>
  ({ folder: '/x', board: { run: id(), nodes, areas: [] } }) as unknown as View
const all = async (view: View) => {
  openOldNow(dir, view.board)
  let count = 0
  for (let n = 1; n;) {
    count += n = await moveOld(dir, view)
  }
  return count
}
const text = (view: View) => readFileSync(oldFile(dir, view.board.run), 'utf8')

it('takes only who is over for long and whom nobody who stays needs', () => {
  const { top, view } = board(300)
  const { nodes } = view.board
  const plus = (more: Partial<Chat>, under = top) => {
    const n = ended(under, more)
    nodes.push(n)
    return n
  }
  const stays = [
    plus({ end: Date.now() - 1000 }),
    plus({ archived: false, state: 'Working' }),
    plus({ retired: true }),
    plus({ messages: [{ from: 'You', text: 'hi' }] as never }),
    plus({ observed: undefined }),
    plus({ helper: 'Speed' as never }),
    plus({ name: 'Bolt' })
  ]
  const [asked, shown] = [plus({}), plus({})]
  const mother = plus({ helper: 'Provider' })
  const child = plus({ archived: false, state: 'Working' }, mother)
  // A start hook that came late: the child stands before the one it lives under.
  const late = plus({ helper: 'Provider' })
  nodes.splice(1, 0, ended(late, { archived: false, state: 'Working' }))
  const same = plus({})
  nodes.push({ ...same })
  stays.push(asked, shown, mother, child, late, nodes[1], same)
  const inRow = plus({ helper: 'Worker' })
  // The last thirty of a session are handed on when it is reloaded.
  const last = Array.from({ length: 30 }, () => plus({}))
  view.selected = shown.id
  view.board.areas = [
    {
      id: 'a',
      name: 'A',
      manager: top.id,
      checks: [
        { id: 'c', text: 't', assignee: asked.id, given: [inRow.id], waits: 'Bolt: finish it' }
      ]
    }
  ] as never
  const go = new Set(movable(view))
  expect(stays.filter((n) => go.has(n))).toEqual([])
  expect(last.filter((n) => go.has(n))).toEqual([])
  expect(go.has(inRow)).toBe(true)
  expect(go.size).toBeGreaterThan(300)
})
/** How many stay: the two agents, and the last ones of each session with those they live under. */
const staying = (view: View) => view.board.nodes.length - movable(view).length

it('all of them leave in parts, and the way back gives the very same board', async () => {
  const { view } = board(2500)
  const before = structuredClone(view.board)
  const holder = view.board.nodes
  const stay = staying(view)
  openOldNow(dir, view.board)
  const first = await moveOld(dir, view)
  expect(first).toBe(2000)
  // Between two rounds life goes on.
  view.board.nodes.push(ended(view.board.nodes[0], { end: Date.now() }))
  before.nodes.push(structuredClone(view.board.nodes.at(-1)!))
  const rest = await all(view)
  expect(first + rest + view.board.nodes.length).toBe(before.nodes.length)
  expect(view.board.nodes.length).toBeLessThanOrEqual(stay + 1)
  expect(view.board.nodes).toBe(holder)
  const back = structuredClone(view.board)
  expect(putBack(back, text(view))).toBe(first + rest)
  expect(back).toEqual(before)
})
it('a crash before the state was saved loses nothing and doubles nothing', async () => {
  const { view } = board()
  const saved = structuredClone(view.board)
  await all(view)
  closeOld(view.board.run)
  // The old state comes up again, the file has them all, and its last line was cut off.
  appendFileSync(oldFile(dir, view.board.run), '{"after":null,"row":{"id"')
  const back = structuredClone(saved)
  expect(putBack(back, text(view))).toBe(0)
  expect(back).toEqual(saved)
  const again = { ...view, board: structuredClone(saved) } as View
  const count = await all(again)
  expect(count).toBeGreaterThan(200)
  const whole = structuredClone(again.board)
  expect(putBack(whole, text(again))).toBe(count)
  expect(whole).toEqual(saved)
})
it('one that changed while it was written stays', async () => {
  const { view } = board()
  const n = movable(view).at(-1)!
  openOldNow(dir, view.board)
  const moving = moveOld(dir, view)
  // Its lines are made now, and the file is not even open yet.
  for (let i = 0; i < 5; i++) {
    await Promise.resolve()
  }
  n.archived = false
  expect(await moving).toBeGreaterThan(200)
  expect(view.board.nodes).toContain(n)
  expect(text(view)).toContain(n.id)
})
it('late events end the same as on a board that nobody ever left', async () => {
  vi.useFakeTimers({ toFake: ['Date'] })
  const { top, view } = board()
  const sub = ended(top, { helper: 'Provider', observed: 'sub', name: 'Reader', steps: ['one'] })
  const deep = ended(sub, { helper: 'Provider', observed: 'deep', name: 'Deep' })
  view.board.nodes.splice(1, 0, sub, deep)
  const twin = structuredClone(view)
  await all(view)
  // The app started again meanwhile.
  closeOld(view.board.run)
  openOldNow(dir, view.board)
  expect(view.board.nodes).not.toContain(deep)
  const seen = (v: View) =>
    JSON.parse(JSON.stringify(v.board.nodes.filter((n) => [sub.id, deep.id].includes(n.id))))
  const known = new Set(twin.board.nodes.map((n) => n.id))
  for (const more of [
    { subtype: 'task_progress', status: 'running', summary: 'late' },
    { subtype: 'task_notification', status: 'completed' },
    { subtype: 'task_started', status: 'running', description: 'Deep' },
    { subtype: 'task_progress', status: 'running', summary: 'at it' },
    { subtype: 'task_notification', status: 'completed', summary: 'over' }
  ]) {
    for (const v of [view, twin]) {
      const frame = { type: 'system', task_id: 'deep', ...more } as never
      nativeEvents(v.board.nodes[0], v, frame, () => undefined)
    }
    expect(seen(view)).toEqual(seen(twin))
    expect(view.board.nodes.filter((n) => !known.has(n.id))).toEqual([])
    expect(new Set(view.board.nodes.map((n) => n.id)).size).toBe(view.board.nodes.length)
  }
})
it('the same key of another session is another one', async () => {
  const { top, two, view } = board()
  const sub = ended(top, { helper: 'Provider', observed: 'same' })
  view.board.nodes.splice(1, 0, sub)
  await all(view)
  expect(view.board.nodes).not.toContain(sub)
  const alone = agent()
  view.board.nodes.push(alone)
  expect(backOnBoard(view.board, two, 'same')).toBeUndefined()
  expect(backOnBoard(view.board, alone, 'same')).toBeUndefined()
  expect(backOnBoard(view.board, top, 'same')).toBe(sub)
  expect(backOnBoard(view.board, top, 'same')).toBeUndefined()
  expect(view.board.nodes.filter((n) => n === sub)).toHaveLength(1)
})
it('one that came back and left again stands once in the way back, as it was last', async () => {
  const { top, view } = board()
  const sub = ended(top, { helper: 'Provider', observed: 'sub', line: 'first' })
  view.board.nodes.splice(1, 0, sub)
  await all(view)
  backOnBoard(view.board, top, 'sub')!.line = 'second'
  view.board.nodes.push(...Array.from({ length: 260 }, () => ended(top)))
  const before = structuredClone(view.board)
  const total = new Set([...text(view).matchAll(/"row":\{"id":"([^"]+)/g)].map((m) => m[1]))
  await all(view)
  expect(view.board.nodes).not.toContain(sub)
  const back = structuredClone(view.board)
  putBack(back, text(view))
  const mine = back.nodes.filter((n) => n.id === sub.id)
  expect(mine).toEqual([JSON.parse(JSON.stringify(sub))])
  expect(new Set(back.nodes.map((n) => n.id)).size).toBe(back.nodes.length)
  expect(back.nodes).toHaveLength(new Set([...total, ...before.nodes.map((n) => n.id)]).size)
})
it('nobody leaves while one that lives under it stays, wherever the two stand', async () => {
  const { top, view } = board(0)
  // The start hook of the upper one came late: its child stands first, out of reach of this part.
  const upper = ended(top, { helper: 'Provider', observed: 'upper' })
  const child = ended(upper, { observed: 'child' })
  const others = Array.from({ length: 2100 }, () => ended(top))
  view.board.nodes.push(child, ...others.slice(0, 1000), upper, ...others.slice(1000))
  openOldNow(dir, view.board)
  expect(await moveOld(dir, view)).toBe(1999)
  expect(view.board.nodes).toContain(child)
  expect(view.board.nodes).toContain(upper)
  // One that is started again while the lines are written keeps those above it as well.
  const { view: two } = board()
  const mother = ended(two.board.nodes[0], { helper: 'Provider' })
  const late = ended(mother)
  two.board.nodes.splice(1, 0, mother, late)
  openOldNow(dir, two.board)
  const moving = moveOld(dir, two)
  for (let i = 0; i < 5; i++) {
    await Promise.resolve()
  }
  late.observed = 'another key'
  expect(await moving).toBeGreaterThan(200)
  expect(two.board.nodes).toContain(late)
  expect(two.board.nodes).toContain(mother)
})
it('one of two that come back stands behind the one it lives under', async () => {
  const { top, view } = board()
  const [a, b] = ['a', 'b'].map((observed) => ended(top, { helper: 'Provider', observed }))
  view.board.nodes.splice(1, 0, b, a)
  await all(view)
  const start = {
    type: 'system',
    subtype: 'task_started',
    task_id: 'a',
    status: 'running',
    description: 'A',
    parent_task_id: 'b'
  }
  nativeEvents(top, view, start as never, () => undefined)
  const order = view.board.nodes.filter((n) => [a.id, b.id].includes(n.id)).map((n) => n.observed)
  expect([a.parent, order]).toEqual([b.id, ['b', 'a']])
})
it('a parent that comes back after its child stands before it: a reload sees the child at work', async () => {
  const { top, view } = board()
  const upper = ended(top, { helper: 'Provider', observed: 'upper' })
  view.board.nodes.splice(1, 0, upper)
  await all(view)
  const say = (more: object) =>
    nativeEvents(
      view.board.nodes[0],
      view,
      { type: 'system', subtype: 'task_started', status: 'running', ...more } as never,
      () => undefined
    )
  say({ task_id: 'child', description: 'Child' })
  say({ task_id: 'grand', description: 'Grand', parent_task_id: 'child' })
  // Only now it is told whom the child works for.
  say({ task_id: 'child', description: 'Child', parent_task_id: 'upper' })
  const names = view.board.nodes.slice(-3).map((n) => n.observed)
  expect(names).toEqual(['upper', 'child', 'grand'])
  expect(workingHelpers(view.board.nodes, top).map((n) => n.observed)).toEqual(['child', 'grand'])
})
it('many pieces in a very long list stay within what a window takes at once', async () => {
  const { top, view } = board(0)
  for (let i = 0; i < 60_000; i++) {
    view.board.nodes.push(i % 200 ? ended(top, { end: Date.now() }) : ended(top))
  }
  openOldNow(dir, view.board)
  const long = view.board.nodes.length
  const moved = await moveOld(dir, view)
  expect(moved).toBeGreaterThan(40)
  expect(3 * moved * long).toBeLessThan(10_000_000)
})
it('while the file cannot be read nobody gets a new id: what is said waits, and all is as it was', async () => {
  const { top, view } = board()
  const alone = agent()
  const sub = ended(top, { helper: 'Provider', observed: 'sub', name: 'Reader' })
  const deep = ended(sub, { helper: 'Provider', observed: 'deep', name: 'Deep' })
  const other = ended(alone, { helper: 'Provider', observed: 'sub', name: 'Other session' })
  // Its last thirty stay with a session.
  const later = Array.from({ length: 30 }, () => ended(alone))
  view.board.nodes.splice(1, 0, sub, deep, alone, other, ...later)
  await all(view)
  const { run, nodes } = view.board
  closeOld(run)
  const file = oldFile(dir, run)
  renameSync(file, `${file}.away`)
  mkdirSync(file)
  expect(() => openOldNow(dir, view.board)).toThrow()
  expect(nodes.filter((n) => [sub, deep, other].includes(n))).toEqual([])
  const stay = [...nodes]
  const say = (more: object) =>
    nativeEvents(top, view, { type: 'system', ...more } as never, () => undefined)
  say({ subtype: 'task_started', status: 'running', task_id: 'sub', description: 'Reader' })
  say({ subtype: 'task_progress', status: 'running', task_id: 'sub', summary: 'at it' })
  say({
    subtype: 'task_started',
    status: 'running',
    task_id: 'new',
    description: 'New one',
    parent_task_id: 'sub'
  })
  await expect(openOld(dir, view.board)).rejects.toThrow()
  expect(nodes).toEqual(stay)
  rmdirSync(file)
  renameSync(`${file}.away`, file)
  await openOld(dir, view.board)
  const added = nodes.filter((n) => !stay.includes(n))
  expect(added.map((n) => [n.name, n.parent, n.state])).toEqual([
    ['Reader', top.id, 'Working'],
    ['New one', sub.id, 'Working']
  ])
  expect([added[0].id, added[0].line]).toEqual([sub.id, 'at it'])
  // The child of the one that came back, and the same key of the other session, are still found.
  expect(backOnBoard(view.board, top, 'deep')).toMatchObject({ id: deep.id, parent: sub.id })
  expect(backOnBoard(view.board, alone, 'sub')).toMatchObject({ id: other.id, parent: alone.id })
  // The app is started again: still each of them once.
  closeOld(run)
  openOldNow(dir, view.board)
  expect(['sub', 'deep', 'new'].map((key) => backOnBoard(view.board, top, key))).toEqual([
    undefined,
    undefined,
    undefined
  ])
  expect(new Set(nodes.map((n) => n.id)).size).toBe(nodes.length)
})
it('one that is on the board meanwhile is followed at once, and never works again after its end', async () => {
  const { top, view } = board(0)
  const say = (more: object) =>
    nativeEvents(top, view, { type: 'system', task_id: 'here', ...more } as never, () => undefined)
  openOldNow(dir, view.board)
  say({ subtype: 'task_started', status: 'running', description: 'Here' })
  const here = view.board.nodes.at(-1)!
  closeOld(view.board.run)
  mkdirSync(oldFile(dir, view.board.run))
  expect(() => openOldNow(dir, view.board)).toThrow()
  say({ subtype: 'task_started', status: 'running', description: 'Here', parent_task_id: 'gone' })
  say({ subtype: 'task_notification', status: 'completed' })
  const { state, line } = here
  expect(state).not.toBe('Working')
  rmdirSync(oldFile(dir, view.board.run))
  await openOld(dir, view.board)
  expect([here.state, here.line, view.board.nodes.length]).toEqual([state, line, 2])
})
it('the result of a start that waits is kept too: its second key, and its end', async () => {
  const { top, view } = board(0)
  mkdirSync(oldFile(dir, view.board.run))
  expect(() => openOldNow(dir, view.board)).toThrow()
  const say = (frame: object) => nativeEvents(top, view, frame as never, () => undefined)
  for (const id of ['one', 'two']) {
    const input = { description: id, prompt: id }
    say({
      type: 'assistant',
      message: { content: [{ type: 'tool_use', name: 'Task', id, input }] }
    })
  }
  const result = (id: string, more: object) =>
    say({
      type: 'user',
      message: { content: [{ type: 'tool_result', tool_use_id: id }] },
      tool_use_result: more
    })
  result('one', { isAsync: true, agentId: 'a1' })
  result('two', {})
  say({ type: 'system', subtype: 'task_progress', status: 'running', task_id: 'a1', summary: 'on' })
  rmdirSync(oldFile(dir, view.board.run))
  await openOld(dir, view.board)
  expect(view.board.nodes.slice(1).map((n) => [n.name, n.observed, n.state])).toEqual([
    ['one', 'a1', 'Working'],
    ['two', 'two', 'Done']
  ])
})
it('what was said for a session that is over by then is not made anew', async () => {
  const { top, view } = board(0)
  mkdirSync(oldFile(dir, view.board.run))
  expect(() => openOldNow(dir, view.board)).toThrow()
  const frame = { type: 'system', subtype: 'task_started', status: 'running', task_id: 'x' }
  nativeEvents(top, view, frame as never, () => undefined)
  top.session = 'another'
  rmdirSync(oldFile(dir, view.board.run))
  const before = view.board.nodes.length
  await openOld(dir, view.board)
  expect(view.board.nodes).toHaveLength(before)
})
it.each(['now', 'open'] as const)(
  'a file that could not be read (%s) is tried again soon, by itself',
  async (how) => {
    const { view } = board(0)
    const file = oldFile(dir, view.board.run)
    mkdirSync(file)
    const log: string[] = []
    const act = {
      update: () => undefined,
      saved: async () => undefined,
      log: (l: string) => log.push(l)
    }
    const c = clearing(join(dir, 'director.json'), () => [view], act, { again: 20 })
    try {
      await c[how](view)
      expect(log).toHaveLength(1)
      await new Promise((r) => setTimeout(r, 90))
      rmdirSync(file)
      await vi.waitFor(() => expect(log.at(-1)).toMatch(/could be read now/), 3000)
    } finally {
      c.stop()
    }
  }
)
it('one with words of every kind comes back as it was, from this run and from the file', async () => {
  for (const again of [false, true]) {
    const top = agent()
    const rows = Array.from({ length: 230 }, (_, i) =>
      ended(top, { line: `Zeile ${i} \u00e4\u20ac\u{1f600} "\\n"\n`, observed: `k${i}` })
    )
    const v = viewOf([top, ...rows])
    openOldNow(dir, v.board)
    const before = structuredClone(rows[150])
    expect(await moveOld(dir, v)).toBeGreaterThan(100)
    if (again) {
      closeOld(v.board.run)
      openOldNow(dir, v.board)
    }
    expect(v.board.nodes).not.toContain(rows[150])
    const back = backOnBoard(v.board, top, 'k150')
    expect(back).toEqual(before)
    // Whoever still holds it holds the one on the board, not a second one.
    expect(back === rows[150]).toBe(!again)
    expect(backOnBoard(v.board, top, 'k150')).toBeUndefined()
    expect(v.board.nodes.filter((n) => n.observed === 'k150')).toHaveLength(1)
  }
})

it('who was put away long ago keeps only the last events it heard', () => {
  const heard = Array.from({ length: 1000 }, (_, i) => `s/Stop/${i}`)
  const old = { archived: true, end: Date.now() - 2 * HOUR, eventIds: heard }
  const put = agent(old)
  const others = [
    agent({ eventIds: heard }),
    agent({ ...old, end: Date.now() - HOUR / 2 }),
    agent({ ...old, state: 'Working' }),
    agent({ ...old, eventIds: heard.slice(0, 5) })
  ]
  const { board } = viewOf([put, ...others])
  const before = others.map((n) => n.eventIds)
  expect(forgetEvents(board)).toBe(true)
  expect(put.eventIds).toEqual(heard.slice(-20))
  expect(others.map((n) => n.eventIds)).toEqual(before)
  expect(forgetEvents(board)).toBe(false)
})

it('a file that cannot be read stops the move: nobody leaves unseen', async () => {
  const { view } = board()
  mkdirSync(oldFile(dir, view.board.run))
  expect(() => openOldNow(dir, view.board)).toThrow()
  await expect(openOld(dir, view.board)).rejects.toThrow()
  expect(await moveOld(dir, view)).toBe(0)
  expect(movable(view).length).toBeGreaterThan(200)
})
it('the safety copy is made once, and only of two files that belong together', async () => {
  const state = join(dir, 'director.json')
  writeFileSync(state, '{"a":1}')
  writeFileSync(`${state}.changes`, 'not its mark\n[]')
  expect(await safetyCopy(state)).toBe(false)
  expect(existsSync(`${state}.before-old-rows`)).toBe(false)
  rmSync(`${state}.changes`)
  expect(await safetyCopy(state)).toBe(true)
  writeFileSync(state, '{"a":2}')
  expect(await safetyCopy(state)).toBe(true)
  expect(readFileSync(`${state}.before-old-rows`, 'utf8')).toBe('{"a":1}')
})
it('without a safety copy none leaves; with it they go, and the state is saved after each part', async () => {
  const { view } = board()
  const state = join(dir, 'director.json')
  writeFileSync(state, '{}')
  writeFileSync(`${state}.changes`, 'foreign')
  const log: string[] = []
  const saved = vi.fn(async () => undefined)
  const act = { update: vi.fn(), saved, log: (l: string) => void log.push(l) }
  const one = clearing(state, () => [view], act, { first: 1, every: 1e6, between: 1 })
  await vi.waitFor(() => expect(log).toHaveLength(1), 10_000)
  one.stop()
  expect([view.board.nodes.length > 300, log[0]]).toEqual([
    true,
    expect.stringContaining('none was moved')
  ])
  rmSync(`${state}.changes`)
  const two = clearing(state, () => [view], act, { first: 1, every: 1e6, between: 1 })
  await vi.waitFor(() => expect(log).toHaveLength(2), 10_000)
  two.stop()
  expect(movable(view)).toEqual([])
  expect(view.board.nodes.length).toBeLessThan(120)
  expect(act.update).toHaveBeenCalledOnce()
}, 25_000)
it('the tool writes the whole state beside the saved one', async () => {
  const { view } = board()
  const before = structuredClone(view.board)
  await all(view)
  // As the app leaves it when it is closed: the state, and beside it what changed since.
  const state = { board: structuredClone(before), others: [] as unknown[] }
  const file = journal(join(dir, 'director.json'), () => state)
  await file.save()
  state.board = structuredClone(view.board)
  await file.save()
  expect(readFileSync(join(dir, 'director.json.changes'), 'utf8')).toContain('nodes')
  execFileSync(process.execPath, ['config/agent-map/old-rows-back.mjs', dir])
  const whole = JSON.parse(readFileSync(join(dir, 'director.json.with-old-rows'), 'utf8'))
  expect(whole.board).toEqual(JSON.parse(JSON.stringify(before)))
  // A run that was closed keeps its own file: its rows come back there.
  const closed = `run-${view.board.run}.json`
  writeFileSync(join(dir, closed), JSON.stringify({ board: view.board }))
  rmSync(join(dir, 'director.json.with-old-rows'))
  const back = () =>
    execFileSync(process.execPath, ['config/agent-map/old-rows-back.mjs', dir], { stdio: 'pipe' })
  // Open again: its rows belong to the state, not to the older file as well.
  back()
  expect(existsSync(join(dir, `${closed}.with-old-rows`))).toBe(false)
  rmSync(join(dir, 'director.json.with-old-rows'))
  // Something newer beside the state: nothing at all is written.
  writeFileSync(join(dir, 'director.json.next'), '{}')
  expect(back).toThrow(/is newer/)
  expect(readdirSync(dir).filter((n) => n.includes('with-old-rows'))).toEqual([])
  rmSync(join(dir, 'director.json.next'))
  // Another run is open: then this one has its rows back in its own file.
  writeFileSync(join(dir, 'director.json'), JSON.stringify({ board: { run: id(), nodes: [] } }))
  back()
  const run = JSON.parse(readFileSync(join(dir, `${closed}.with-old-rows`), 'utf8'))
  expect(run.board).toEqual(JSON.parse(JSON.stringify(before)))
  expect(back).toThrow(/there already/)
})
it('entries that leave a list go as small steps: whoever stands behind them is not sent again', () => {
  const list = Array.from({ length: 1000 }, (_, i) => ({ id: `n${i}`, text: 'x'.repeat(100) }))
  const next = { nodes: [...list.filter((_, i) => i % 7 && i !== 999), { id: 'new', text: 'y' }] }
  const old = copyOf({ nodes: list }) as Record<string, unknown>
  const start = structuredClone(old)
  const steps = changes(old, next)
  expect(old).toEqual(next)
  apply(start, steps)
  expect(start).toEqual(next)
  expect(JSON.stringify(steps).length).toBeLessThan(10000)
  // Two of one name, or another order, still come out right.
  const odd = copyOf({ nodes: [{ id: 'a' }, { id: 'b' }, { id: 'a', x: 1 }] }) as Record<
    string,
    unknown
  >
  changes(odd, { nodes: [{ id: 'b' }, { id: 'a' }] })
  expect(odd).toEqual({ nodes: [{ id: 'b' }, { id: 'a' }] })
})
