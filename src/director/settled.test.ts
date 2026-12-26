import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { isSettled, passOver, SETTLED_WAIT } from './settled'
import { copyOf } from './state-changes'
import { journal } from './state-journal'
import { savedState } from './state-saver'
import { separateCutOff } from './cut-off-migration'
import { windowBoard } from './window-view'
import { windowFeed, windowState } from './window-changes'
import { saveBoard, type Chat, type View } from './shared'

const agent = (id: string, more: Partial<Chat> = {}) =>
  ({ id, name: id, parent: 'top', state: 'Idle', messages: [], worked: 0, ...more }) as Chat
const over = { archived: true, helper: 'Worker', observed: 'claude-worker', retired: true } as const
const view = () =>
  ({
    board: {
      run: 'r',
      areas: [],
      nodes: [
        agent('top', { parent: null }),
        agent('open'),
        agent('put away', { archived: true }),
        ...Array.from({ length: 40 }, (_, i) => agent(`over ${i}`, { ...over, state: 'Done' }))
      ]
    }
  }) as unknown as View

beforeEach(() => void vi.useFakeTimers())
afterEach(() => void vi.useRealTimers())

function screen(shared: View) {
  const drawn = () => ({ ...shared, board: windowBoard(shared) }) as View
  let seen: View | undefined
  const window = windowState(
    (v) => (seen = v),
    async () => {}
  )
  const feed = windowFeed(
    (u) => window.take(structuredClone(u)),
    () => void feed.tell(drawn())
  )
  return { tell: () => feed.tell(drawn()), drawn, seen: () => seen }
}

it('only a helper inside a chat that was put away counts as settled', () => {
  expect(isSettled(agent('a', over))).toBe(true)
  expect(isSettled(agent('a', { ...over, archived: false }))).toBe(false)
  expect(isSettled(agent('a', { archived: true }))).toBe(false)
  expect([undefined, null, 'archived', 3].some(isSettled)).toBe(false)
})

it('the window shows a change in any other agent at once, and one in a settled agent soon', () => {
  const shared = view()
  const s = screen(shared)
  s.tell()
  const [, open, away, first, second] = shared.board.nodes
  open.line = 'new'
  away.line = 'new too'
  first.line = 'late'
  s.tell()
  expect(s.seen()!.board.nodes[1].line).toBe('new')
  expect(s.seen()!.board.nodes[2].line).toBe('new too')
  expect(s.seen()!.board.nodes[3].line).toBeUndefined()
  // Nothing else happens any more: it still arrives.
  vi.advanceTimersByTime(SETTLED_WAIT)
  expect(s.seen()).toEqual(s.drawn())
  // One that comes back is no longer settled.
  second.archived = false
  s.tell()
  expect(s.seen()!.board.nodes[4].archived).toBe(false)
})

it('new, gone and moved ones are never passed over', () => {
  const shared = view()
  const s = screen(shared)
  s.tell()
  shared.board.nodes.push(agent('newest', { ...over }))
  s.tell()
  expect(s.seen()).toEqual(s.drawn())
  shared.board.nodes.splice(7, 2)
  s.tell()
  expect(s.seen()).toEqual(s.drawn())
  shared.board.nodes.reverse()
  s.tell()
  expect(s.seen()).toEqual(s.drawn())
})

it('is quiet again after the last whole comparison, however many came before', () => {
  const again = vi.fn(() => void pass.next())
  const pass = passOver(again)
  expect(pass.next()).toBeUndefined()
  for (let i = 0; i < 30; i++) {
    vi.advanceTimersByTime(SETTLED_WAIT / 100)
    expect(pass.next()).toBe(isSettled)
  }
  vi.advanceTimersByTime(SETTLED_WAIT * 10)
  expect(again).toHaveBeenCalledTimes(1)
  expect(pass.next()).toBeUndefined()
  expect(pass.next(true)).toBeUndefined()
  vi.advanceTimersByTime(SETTLED_WAIT * 10)
  expect(again).toHaveBeenCalledTimes(1)
})

it('on disk a change in a settled agent follows soon, and a clean end has it at once', async () => {
  // The disk itself keeps its own pace.
  vi.useRealTimers()
  vi.useFakeTimers({ toFake: ['performance', 'setTimeout', 'clearTimeout'] })
  const folder = mkdtempSync(join(tmpdir(), 'settled-'))
  const path = join(folder, 'state.json')
  const shared = view()
  const state = () => ({ ...shared, board: saveBoard(shared.board) })
  const later = vi.fn()
  try {
    const file = journal(path, state, { later })
    await file.save()
    shared.board.nodes[1].line = 'new'
    shared.board.nodes[3].line = 'late'
    await file.save()
    const read = () => savedState(path) as unknown as View
    expect(read().board.nodes[1].line).toBe('new')
    vi.advanceTimersByTime(SETTLED_WAIT)
    await file.save()
    expect(read()).toEqual(copyOf(state()))
    shared.board.nodes[4].line = 'last words'
    await file.end(file.now())
    expect(read().board.nodes[4].line).toBe('last words')
  } finally {
    rmSync(folder, { recursive: true, force: true })
  }
})

it('a settled agent is saved as every other: what belongs to a running session stays out', () => {
  const plain = agent('a', over)
  const live = agent('b', { ...over, ready: true, workingSince: Date.now() - 5000 })
  const { nodes } = saveBoard({ run: 'r', areas: [], nodes: [plain, live] })
  expect(nodes[0]).toEqual(plain)
  expect(nodes[1]).toMatchObject({ ready: undefined, workingSince: undefined, worked: 5000 })
})

it('a start does not go through the whole board for each agent', () => {
  let reads = 0
  const nodes = new Proxy([] as Chat[], { get: (list, key) => (reads++, Reflect.get(list, key)) })
  separateCutOff(agent('a', { queued: [{ from: 'You', text: 'Go on', at: 1 }] }), nodes)
  expect(reads).toBe(0)
})
