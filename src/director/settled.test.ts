import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { isSettled, passOver, SETTLED_WAIT } from './settled'
import { copyOf } from './state-changes'
import { journal } from './state-journal'
import { savedState } from './state-saver'
import { windowBoard, windowBoards } from './window-view'
import { LATEST, TURNS, windowFeed, windowState } from './window-changes'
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
  const boards = windowBoards(() => void draw())
  const draw = () => feed.tell({ ...shared, board: boards.board(shared) } as View)
  let fail = false
  let seen: View | undefined
  const window = windowState(
    (v) => (seen = v),
    async () => {}
  )
  const feed = windowFeed(
    (u) => {
      if (fail) {
        fail = false
        throw new Error('send failed')
      }
      window.take(structuredClone(u))
    },
    undefined,
    boards
  )
  const tell = () => {
    boards.changed()
    return draw()
  }
  return {
    tell,
    draw,
    drawn,
    fail: () => (fail = true),
    again: () => feed.again(),
    seen: () => seen
  }
}

it('only a helper inside a chat that was put away counts as settled', () => {
  expect(isSettled(agent('a', over))).toBe(true)
  expect(isSettled(agent('a', { ...over, archived: false }))).toBe(false)
  expect(isSettled(agent('a', { archived: true }))).toBe(false)
  expect([undefined, null, 'archived', 3].some(isSettled)).toBe(false)
})

it('the window shows a change in an open agent at once, and one in an agent that was put away soon', () => {
  const shared = view()
  const s = screen(shared)
  s.tell()
  const [, open, away, first, second] = shared.board.nodes
  open.line = 'new'
  away.line = 'new too'
  first.line = 'late'
  s.tell()
  expect(s.seen()!.board.nodes[1].line).toBe('new')
  expect(s.seen()!.board.nodes[2].line).toBeUndefined()
  expect(s.seen()!.board.nodes[3].line).toBeUndefined()
  // Nothing else happens any more: it still arrives.
  vi.advanceTimersByTime(SETTLED_WAIT)
  expect(s.seen()).toEqual(s.drawn())
  // One that comes back is no longer settled.
  second.archived = false
  s.tell()
  expect(s.seen()!.board.nodes[4].archived).toBe(false)
})

it('an agent that was put away can be opened, closed and brought back at any time', () => {
  const shared = view()
  const s = screen(shared)
  const away = shared.board.nodes[2]
  away.messages = [{ from: 'You', text: 'Early words', at: 1 }] as Chat['messages']
  s.tell()
  const seen = () => s.seen()!.board.nodes[2]
  expect(seen()).toMatchObject({ messages: [], messagePreview: 'Early words' })
  const look = (id: string) => {
    shared.selected = id
    s.tell()
    expect(s.seen()).toEqual(s.drawn())
  }
  look(away.id)
  expect(seen().messages).toHaveLength(1)
  away.messages.push({ from: 'You', text: 'Older words', at: 0 } as Chat['messages'][number])
  look(away.id)
  expect(seen().messages).toHaveLength(2)
  look('top')
  expect(seen().messages).toEqual([])
  away.line = 'late'
  look(away.id)
  away.line = 'later'
  look('top')
  away.archived = false
  look('top')
  away.archived = true
  away.line = 'last'
  look('top')
})

it('a window that begins anew has all of it, also what an agent put away has new', () => {
  const shared = view()
  const s = screen(shared)
  s.tell()
  shared.board.nodes[2].state = 'Stopped'
  s.again()
  s.tell()
  vi.advanceTimersByTime(SETTLED_WAIT)
  expect(s.seen()).toEqual(s.drawn())
})

it('a picture reads nothing of those put away but the few whose turn it is', () => {
  const read = new Set<string>()
  const shared = view()
  const many = Array.from({ length: 1000 }, (_, i) => {
    const n = agent(`old ${i}`, { archived: true, state: 'Done' })
    Object.defineProperty(n, 'result', {
      enumerable: true,
      get: () => (read.add(n.id), 'All of it is finished.')
    })
    return n
  })
  shared.board.nodes.push(...many)
  const s = screen(shared)
  s.tell()
  expect(read.size).toBe(1000)
  read.clear()
  for (let i = 0; i < 50; i++) {
    shared.board.nodes[1].line = `step ${i}`
    s.tell()
  }
  expect(read.size).toBe(0)
  const most: number[] = []
  const all = new Set<string>()
  for (let i = 0; i < TURNS; i++) {
    vi.advanceTimersByTime(SETTLED_WAIT / TURNS)
    most.push(read.size)
    read.forEach((id) => all.add(id))
    read.clear()
  }
  expect(Math.max(...most)).toBeLessThanOrEqual(1000 / TURNS + 1)
  expect(all.size).toBe(1000)
  // Then it is quiet.
  vi.advanceTimersByTime(SETTLED_WAIT * 10)
  expect(read.size).toBe(0)
  expect(vi.getTimerCount()).toBe(0)
})

it('a long open chat is looked at at its end, and the rest of it in turns', () => {
  const read = new Set<number>()
  const word = (i: number, id?: string) => {
    const m = { id, from: 'You', at: i, tool: true, result: 'running' }
    return Object.defineProperty(m, 'text', {
      enumerable: true,
      get: () => (read.add(i), `Word ${i}`)
    }) as unknown as Chat['messages'][number]
  }
  for (const name of [undefined, (i: number) => `m${i}`]) {
    const shared = view()
    const many = Array.from({ length: 9000 }, (_, i) => word(i, name?.(i)))
    const top = shared.board.nodes[0]
    top.messages = many
    const s = screen(shared)
    const seen = () => s.seen()!.board.nodes[0].messages
    s.tell()
    read.clear()
    s.tell()
    expect(read.size).toBeLessThanOrEqual(LATEST + 1)
    read.clear()
    for (let i = 0; i < 20; i++) {
      many.push(word(9000 + i, name?.(9000 + i)))
      s.tell()
      expect(seen()).toHaveLength(9001 + i)
    }
    // The preview is the first one.
    read.delete(0)
    expect(Math.min(...read)).toBeGreaterThanOrEqual(9000 - LATEST)
    // Near the end at once, further up in its turn; also one that is another object now.
    many[8990].result = 'done'
    many[40].result = 'done'
    many[5000] = { ...word(5000, name?.(5000)), result: 'failed' } as never
    s.tell()
    expect(seen()[8990].result).toBe('done')
    let most = 0
    for (let i = 0; i < TURNS; i++) {
      read.clear()
      vi.advanceTimersByTime(SETTLED_WAIT / TURNS)
      most = Math.max(most, read.size)
    }
    expect(most).toBeLessThan(LATEST + 9000 / TURNS + 300)
    expect([seen()[40].result, seen()[5000].result]).toEqual(['done', 'failed'])
    expect(s.seen()).toEqual(s.drawn())
    // Earlier ones that are read in, ones that are gone, and another list.
    many.unshift(word(-1, name?.(-1)))
    s.tell()
    expect(s.seen()).toEqual(s.drawn())
    many.splice(100, 7)
    s.tell()
    expect(s.seen()).toEqual(s.drawn())
    many.splice(0, 500)
    s.tell()
    expect(s.seen()).toEqual(s.drawn())
    top.messages = many.slice(0, 8000).reverse()
    s.tell()
    expect(s.seen()).toEqual(s.drawn())
    vi.advanceTimersByTime(SETTLED_WAIT)
  }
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
    expect(pass.next()).toBeDefined()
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

it('mixed changes keep the open chat current and settle the entire window', () => {
  for (const seed of [13, 719, 6211, 13789]) {
    let random = seed
    const pick = (length: number) => {
      random = (Math.imul(random, 1664525) + 1013904223) >>> 0
      return Math.floor((random / 2 ** 32) * length)
    }
    const message = (at: number): Chat['messages'][number] => ({
      from: 'You',
      text: String(at),
      at
    })
    const shared = view()
    shared.board.nodes.slice(0, 5).forEach((n) => {
      n.messages = Array.from({ length: 380 }, (_, at) => message(at))
    })
    const s = screen(shared)
    s.tell()
    for (let step = 0; step < 600; step++) {
      const nodes = shared.board.nodes
      const n = nodes[pick(nodes.length)]
      const shown =
        nodes.find((v) => v.id === shared.selected && !v.removed && !v.closing) ?? nodes[0]
      const messages = shown.messages
      const at = pick(messages.length)
      switch (pick(16)) {
        case 0:
          n.line = String(step)
          break
        case 1:
          n.archived = !n.archived
          break
        case 2:
          shared.selected = n.id
          break
        case 3:
          shared.selected = undefined
          break
        case 4:
          nodes.push(agent(`added ${step}`, { archived: !!pick(2) }))
          break
        case 5:
          if (nodes.length > 1) nodes.splice(nodes.indexOf(n), 1)
          break
        case 6:
          nodes.reverse()
          break
        case 7:
          messages.push(message(step))
          break
        case 8:
          messages.unshift(message(-step))
          break
        case 9:
          messages.splice(at, pick(12))
          break
        case 10:
          if (messages[at]) messages[at].text = `edited ${step}`
          break
        case 11:
          shown.messages = [...messages, ...Array.from({ length: pick(40) }, (_, i) => message(i))]
          break
        case 12:
          s.again()
          break
        case 13:
          shown.line = `retry ${step}`
          s.fail()
          expect(s.tell).toThrow('send failed')
          break
        case 14:
          n.removed = !n.removed
          break
        case 15: {
          shown.line = `after comparison failed ${step}`
          const broken = {
            get value() {
              throw new Error('comparison failed')
            }
          }
          const board = Object.assign(shared.board, { broken })
          try {
            expect(s.tell).toThrow('comparison failed')
          } finally {
            delete (board as Partial<typeof board>).broken
          }
          break
        }
      }
      s.tell()
      const picture = s.drawn()
      expect(s.seen()!.board.nodes.map((v) => v.id)).toEqual(picture.board.nodes.map((v) => v.id))
      const selected =
        nodes.find((v) => v.id === shared.selected && !v.removed && !v.closing) ?? nodes[0]
      for (const [i, wanted] of picture.board.nodes.entries()) {
        const actual = s.seen()!.board.nodes[i]
        if (!wanted.archived || wanted.id === selected.id) {
          expect({ ...actual, messages: actual.messages.slice(-LATEST) }).toEqual({
            ...wanted,
            messages: wanted.messages.slice(-LATEST)
          })
        } else {
          expect(actual.messages).toEqual([])
        }
      }
      if (step % 37 === 36 || step === 599) {
        vi.advanceTimersByTime(SETTLED_WAIT)
        expect(s.seen()).toEqual(picture)
        expect(vi.getTimerCount()).toBe(0)
      } else {
        vi.advanceTimersByTime(pick(SETTLED_WAIT / 5))
      }
    }
  }
})

it('a checklist edit near the start of a long list is sent immediately', () => {
  const shared = view()
  const checks = Array.from({ length: 400 }, (_, i) => ({ id: String(i), text: `Item ${i}` }))
  shared.board.areas.push({ id: 'area', checks } as View['board']['areas'][number])
  const s = screen(shared)
  s.tell()
  s.tell()
  checks[1].text = 'Revised item'
  s.tell()
  expect(s.seen()!.board.areas[0].checks[1].text).toBe('Revised item')
})
