import { expect, it } from 'vitest'
import { work, workingTeam } from './fixtures/working-team'
import { mapBoard } from './board'
import { phoneView } from './phone-view'
import { windowBoard } from './window-view'
import { windowFeed, windowState, type Update } from './window-changes'
import type { Chat, View } from './shared'

const small = () => {
  const view = workingTeam()
  view.board.nodes = view.board.nodes.slice(0, 36)
  view.board.nodes.forEach((n) => n.messages.splice(0, n.messages.length - 6))
  return view
}
/** As the main process makes it for each update: new objects around the same texts. */
const drawn = (view: View): View => ({ ...view, board: windowBoard(view) })
/** What crosses to the window arrives as a copy. */
const crossed = <T>(v: T): T => structuredClone(v)
function freeze(v: unknown) {
  if (v && typeof v === 'object' && !Object.isFrozen(v)) {
    Object.freeze(v)
    Object.values(v).forEach(freeze)
  }
}
/** One window and its main process; `wire` decides what arrives, and when. */
function pair(view: View, wire = (u: Update, arrive: (u: Update) => void) => arrive(u)) {
  let seen: View | undefined
  let shows = 0
  let asked = 0
  const sent: Update[] = []
  const open = () =>
    windowState(
      (v) => {
        freeze(v)
        seen = v
        shows++
      },
      async () => {
        asked++
        feed.again()
        feed.tell(drawn(view))
      }
    )
  let state = open()
  const feed = windowFeed((u) => {
    sent.push(crossed(u))
    wire(crossed(u), (x) => state.take(x))
  })
  return {
    sent,
    tell: () => feed.tell(drawn(view)),
    again: () => feed.again(),
    reload: () => ((seen = undefined), (state = open())),
    seen: () => seen,
    shows: () => shows,
    asked: () => asked
  }
}

let seed = 7
const random = (below: number) => {
  seed = (seed * 1103515245 + 12345) % 2147483648
  return Math.floor((seed / 2147483648) * below)
}
/** Any change the app makes to a view, one at a time. */
function change(view: View, step: number) {
  const { nodes, areas } = view.board
  const n = nodes[random(nodes.length)]
  const area = areas[random(areas.length)]
  const kinds: (() => void)[] = [
    () => work(view.board, step),
    () => void (view.selected = n.id),
    () => void (view.selected = undefined),
    () => void n.messages.push({ from: 'You', text: `Said ${step}`, at: step }),
    () => void n.messages.splice(random(n.messages.length + 1), 1),
    () => void n.messages.shift(),
    () => void (n.messages = []),
    () => void (n.messages = [{ from: n.name, text: `Read anew ${step}`, key: `k${step}` }]),
    () => void nodes.push({ ...structuredClone(n), id: `new-${step}`, name: `New ${step}` }),
    () => void (nodes.length > 24 && nodes.splice(random(nodes.length), 1)),
    () => void nodes.reverse(),
    () => void (n.question = !n.question),
    () => void (n.task = n.task ? undefined : { state: 'open', at: step }),
    () => delete (n as Partial<Chat>).workingSince,
    () => void (n.alerts = { ...n.alerts, [`a${random(4)}`]: step }),
    () => void area.checks.splice(random(area.checks.length + 1), random(3)),
    () => void area.checks.unshift({ id: `i${step}`, text: 'New', state: 'open', revision: 1 }),
    () => void areas.push(areas.shift()!),
    () => void (view.tabs = [{ id: `tab-${random(3)}`, folder: '', state: 'Idle' }]),
    () => void (view.quotas = random(2) ? { claude: { busy: true } } : undefined),
    () => void (view.settings = { font: 12 + random(4) } as View['settings'])
  ]
  kinds[random(kinds.length)]()
}

it('shows the same as the whole view after each of many random changes', () => {
  const view = small()
  const window = pair(view)
  for (let step = 0; step < 1000; step++) {
    change(view, step)
    window.tell()
    const [now, whole] = [window.seen()!, drawn(view)]
    expect(now).toEqual(whole)
    if (step % 50 === 0 && now.board.nodes.length) {
      expect(mapBoard(now.board, 1)).toEqual(mapBoard(whole.board, 1))
      expect(phoneView(now, now.selected)).toEqual(phoneView(whole, whole.selected))
    }
  }
  expect(window.asked()).toBe(0)
})

it('shows another tab, another Director and an empty one just as well', () => {
  const [first, second] = [small(), small()]
  second.board.run = 'second'
  second.board.nodes = second.board.nodes.slice(3, 9)
  const empty = { ...small(), board: { run: 'empty', nodes: [], areas: [] }, terminal: true }
  let seen: View | undefined
  const { take } = windowState(
    (v) => (seen = v),
    async () => {}
  )
  const feed = windowFeed((u) => take(crossed(u)))
  for (const view of [first, second, empty, first, empty, second]) {
    feed.tell(drawn(view))
    expect(seen).toEqual(drawn(view))
  }
})

it('is whole again after the window reloads, whatever it missed meanwhile', () => {
  const view = small()
  const window = pair(view)
  window.tell()
  window.reload()
  view.board.nodes[2].line = 'Said while it was away'
  window.tell()
  expect(window.asked()).toBe(1)
  expect(window.seen()).toEqual(drawn(view))
})

it('heals after lost, doubled and late updates', async () => {
  const view = small()
  let late: Update | undefined
  const window = pair(view, (u, arrive) => {
    const luck = u.from ? random(5) : 4
    if (luck === 0) {
      return
    }
    if (luck === 1) {
      late = u
      return
    }
    arrive(u)
    if (luck === 2) {
      arrive(u)
    }
    if (late) {
      const old = late
      late = undefined
      arrive(old)
    }
  })
  for (let step = 0; step < 600; step++) {
    change(view, step)
    window.tell()
    await undefined
  }
  expect(window.asked()).toBeGreaterThan(20)
  window.again()
  window.tell()
  expect(window.seen()).toEqual(drawn(view))
})

it('never shows a state the view did not have', async () => {
  const view = small()
  const had = new Set<string>()
  let lose = 0
  const window = pair(view, (u, arrive) => (u.from && lose++ % 3 === 0 ? undefined : arrive(u)))
  for (let step = 0; step < 200; step++) {
    change(view, step)
    had.add(JSON.stringify(crossed(drawn(view)).board.nodes.map((n) => [n.id, n.line, n.messages])))
    window.tell()
    await undefined
    const seen = window.seen()!
    expect(had).toContain(JSON.stringify(seen.board.nodes.map((n) => [n.id, n.line, n.messages])))
  }
})

it('sends nothing while nothing changed, and little when one agent did', () => {
  const view = workingTeam()
  const window = pair(view)
  window.tell()
  const whole = JSON.stringify(window.sent[0]).length
  window.tell()
  window.tell()
  expect(window.sent).toHaveLength(1)
  view.board.nodes[4].line = 'Another line'
  window.tell()
  expect(window.sent).toHaveLength(2)
  expect(JSON.stringify(window.sent[1]).length).toBeLessThan(whole / 1000)
})

it('keeps every part that stayed the same, and never touches one it has shown', () => {
  const view = small()
  const window = pair(view)
  window.tell()
  const before = window.seen()!
  view.board.nodes[4].line = 'Another line'
  window.tell()
  const after = window.seen()!
  expect(before.board.nodes[4].line).not.toBe('Another line')
  expect(after.board.nodes[4]).not.toBe(before.board.nodes[4])
  expect(after.board.nodes[5]).toBe(before.board.nodes[5])
  expect(after.board.nodes[0].messages).toBe(before.board.nodes[0].messages)
  expect(after.board.areas).toBe(before.board.areas)
})

it('sends the whole view after a send that failed, and knows what the window has', () => {
  const view = small()
  let broken = false
  let seen: View | undefined
  const { take, have } = windowState(
    (v) => (seen = v),
    async () => {}
  )
  const feed = windowFeed((u) => {
    if (broken) {
      throw new Error('gone')
    }
    take(crossed(u))
  })
  feed.tell(drawn(view))
  expect(feed.has(have())).toBe(true)
  broken = true
  view.board.nodes[3].line = 'Lost on the way'
  expect(() => feed.tell(drawn(view))).toThrow('gone')
  expect(feed.has(have())).toBe(false)
  broken = false
  view.board.nodes[5].line = 'After it'
  feed.tell(drawn(view))
  expect(seen).toEqual(drawn(view))
  expect(feed.has(have())).toBe(true)
})
