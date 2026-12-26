// An agent above is woken for results, questions, stops and replies. What is told while work goes on
// waits for its next turn, 3 minutes at most, and is never lost.
import { expect, it } from 'vitest'
import { keepAnswer, keepHandedIn, troubled } from './answer'
import { PERSON } from './handover-data'
import { check, waiting } from './receipts'
import { teamOne } from './team'
import { WAIT } from './team-note'
import { turnHooks } from './turn-hooks'
import { pendingFor } from './wake-idle'
import { chat, manager, MIN, t0, world } from './team-world'
import type { Hook } from './program-events'
import type { Chat } from './shared'

const SOON = 10000
/** What it was told first, long before. */
const first = (from: string) =>
  ({ messages: [{ from, text: 'go', at: t0 - 1e8 }] }) as Partial<Chat>
const open = { task: { state: 'open', at: t0 } } as Partial<Chat>
const job = (of: string, more: Partial<Chat> = {}) =>
  chat(`job of ${of}`, of, { helper: 'Process', observed: of, state: 'Working', ...more })
const says = (n: Chat, text: string, at: number, from = 'd') =>
  n.messages.push({ from, text, at } as never)
const step = (n: Chat, at: number) =>
  n.messages.push({ from: n.name, text: 'Run the oven', tool: true, at } as never)

/** Ana bakes for Bakery; her oven runs by itself. */
function baking(more: Partial<Chat> = {}) {
  const m = manager('Bakery', first('d'))
  const h = chat('Ana', 'Bakery', { ...open, ...first('Bakery'), ...more })
  const oven = job('Ana')
  const w = world(m, h, oven)
  const woken = (now: number, who: Chat = m) => pendingFor(w.board, who, now)
  return { ...w, m, h, oven, woken }
}

it('a helper whose own work goes on wakes nobody, and comes along with the next turn', () => {
  const { board, m, h, woken } = baking()
  step(h, t0 - 1000)
  keepAnswer(h, 'The first tray is in the oven.', t0)
  expect(woken(t0 + SOON)).toBeUndefined()
  const f = { hook_event_name: 'UserPromptSubmit', delivered: (cb) => cb(true) } as Hook
  expect(turnHooks(board, m).start(f)).toContain('The first tray is in the oven.')
  expect(woken(t0 + WAIT + MIN)).toBeUndefined()
})

it('a name inside another word, or a command in a sentence, is no reason to wake', () => {
  const { h, woken } = baking()
  keepAnswer(h, 'Bakeryware is in use and `sh bake.sh` runs.', t0)
  expect(woken(t0 + SOON)).toBeUndefined()
})

it('without another turn all that waited comes in one notice, also after a restart', () => {
  const { board, h } = baking()
  keepAnswer(h, 'Tray one is in.', t0)
  keepAnswer(h, 'Tray two is in.', t0 + 2 * MIN)
  const saved: typeof board = JSON.parse(JSON.stringify(board))
  const m = saved.nodes.find((n) => n.name === 'Bakery')!
  expect(pendingFor(saved, m, t0 + WAIT - 1000)).toBeUndefined()
  const pending = pendingFor(saved, m, t0 + WAIT)!
  expect(pending.text).toContain('Tray one is in.')
  expect(pending.text).toContain('Tray two is in.')
  pending.sent(t0 + WAIT)
  expect(pendingFor(saved, m, t0 + 3 * WAIT)).toBeUndefined()
})

it('what waits is told with news that wakes', () => {
  const { board, m, h } = baking()
  const bo = chat('Bo', 'Bakery', open)
  board.nodes.push(bo)
  keepAnswer(h, 'Tray one is in.', t0)
  keepHandedIn(bo, 'The shop is swept.', t0 + 1000)
  const text = pendingFor(board, m, t0 + SOON)!.text
  expect(text).toContain('The shop is swept.')
  expect(text).toContain('Tray one is in.')
})

it('nothing on the map says that a waiting answer has not arrived', () => {
  const { board, m, h } = baking()
  keepAnswer(h, 'Tray one is in.', t0)
  waiting(board, m, t0 + SOON)
  waiting(board, m, t0 + 5 * MIN)
  expect(m.undelivered).toBeUndefined()
})

it.each([
  ['it asks', (h: Chat) => keepAnswer(h, 'The tray is in. Shall I bake more?', t0)],
  [
    'it has a command for one above to run',
    (h: Chat) => keepAnswer(h, 'The list is ready:\n\n`sh fetch-flour.sh`\n\nI wait for it.', t0)
  ],
  [
    'it has a block of commands',
    (h: Chat) => keepAnswer(h, 'The list is ready:\n```\nsh fetch-flour.sh\n```', t0)
  ],
  [
    'it names its manager',
    (h: Chat) => keepAnswer(h, 'I am waiting for Bakery to fetch the flour.', t0)
  ],
  ['it names one further up', (h: Chat) => keepAnswer(h, 'Now d has to fetch the flour.', t0)],
  [
    'it says far down that something failed',
    (h: Chat) =>
      keepAnswer(h, `Tray one is in.\n\n${'It smells good. '.repeat(400)}\nTray two failed.`, t0)
  ],
  ['it hands in', (h: Chat) => keepHandedIn(h, 'All trays are done.', t0)],
  [
    'it stopped',
    (h: Chat) => {
      keepAnswer(h, 'Tray one is in.', t0)
      h.event = { text: 'stopped before finishing.', at: t0 }
    }
  ],
  [
    'a limit ended it',
    (h: Chat) => {
      keepAnswer(h, 'Tray one is in.', t0)
      h.trouble = 'Usage limit reached'
    }
  ],
  [
    'a question stands in its terminal',
    (h: Chat) => {
      keepAnswer(h, 'Tray one is in.', t0)
      Object.assign(h, { question: true, askedAt: t0 - MIN })
    }
  ],
  [
    'it was spoken to',
    (h: Chat) => {
      keepAnswer(h, 'Tray one is in.', t0 - MIN)
      says(h, 'Use less sugar.', t0 - 1000, 'Bakery')
      keepAnswer(h, 'Less sugar from now on.', t0)
    }
  ],
  [
    'the person spoke to it',
    (h: Chat) => {
      keepAnswer(h, 'Tray one is in.', t0 - MIN)
      says(h, 'Use less sugar.', t0 - 1000, PERSON)
      keepAnswer(h, 'Less sugar from now on.', t0)
    }
  ],
  [
    'another agent wrote to it by itself, past the app',
    (h: Chat) => {
      keepAnswer(h, 'Tray one is in.', t0 - MIN)
      h.addressed = true
      keepAnswer(h, 'Less sugar from now on.', t0)
    }
  ],
  [
    'words crossed its last answer',
    (h: Chat) => {
      says(h, 'Use less sugar.', t0 - MIN - 1000, 'Bakery')
      h.sent = [{ id: 'x', text: 'Use less sugar.', from: 'Bakery', at: t0 - MIN - 1000 } as never]
      keepAnswer(h, 'Tray one is in.', t0 - MIN)
      h.sent = undefined
      keepAnswer(h, 'Less sugar from now on.', t0)
    }
  ],
  [
    'its task is not known as open',
    (h: Chat) => {
      h.task = undefined
      keepAnswer(h, 'Tray one is in.', t0)
    }
  ]
] as [string, (h: Chat) => void][])('a helper wakes at once when %s', (_, act) => {
  const { h, woken } = baking()
  act(h)
  expect(woken(t0 + SOON)).toBeDefined()
})

it('the moment nothing of it goes on any more, its answer wakes', () => {
  const { h, oven, woken } = baking()
  keepAnswer(h, 'Tray one is in.', t0)
  expect(woken(t0 + SOON)).toBeUndefined()
  Object.assign(oven, { state: 'Done', retired: true, archived: true, end: t0 + SOON })
  expect(woken(t0 + 2 * SOON)).toBeDefined()
})

/** Bakery has told the Director something before; Ana and her oven still work. */
function reporting(more: Partial<Chat> = {}) {
  const all = baking(more)
  keepAnswer(all.m, 'We bake.', t0 - 60 * MIN)
  all.m.result!.seen = ['d']
  return all
}

it('a manager whose people still work is heard after three minutes, not at once', () => {
  const { d, m, woken } = reporting()
  step(m, t0 - 1000)
  keepAnswer(m, 'The bread is finished, the cake is in the oven.', t0)
  expect(woken(t0 + SOON, d)).toBeUndefined()
  expect(woken(t0 + WAIT - 1000, d)).toBeUndefined()
  expect(woken(t0 + WAIT, d)?.text).toContain('The bread is finished')
})

it('the three minutes count from the first report, also after a restart, and nothing comes twice', () => {
  const { board, m } = reporting()
  keepAnswer(m, 'The bread is finished.', t0)
  keepAnswer(m, 'The cake is in the oven.', t0 + 2 * MIN)
  const saved: typeof board = JSON.parse(JSON.stringify(board))
  const d = saved.nodes.find((n) => n.name === 'd')!
  expect(pendingFor(saved, d, t0 + WAIT - 1000)).toBeUndefined()
  const pending = pendingFor(saved, d, t0 + WAIT)!
  expect(pending.text).toContain('The bread is finished.')
  expect(pending.text).toContain('The cake is in the oven.')
  pending.sent(t0 + WAIT)
  expect(pendingFor(saved, d, t0 + 60 * MIN)).toBeUndefined()
})

it('a report read with another turn starts no wait for the next one', () => {
  const { board, d, m, woken } = reporting()
  keepAnswer(m, 'The bread is finished.', t0)
  const f = { hook_event_name: 'UserPromptSubmit', delivered: (cb) => cb(true) } as Hook
  expect(turnHooks(board, d).start(f)).toContain('The bread is finished.')
  keepAnswer(m, 'The cake is in the oven.', t0 + 2 * MIN)
  expect(woken(t0 + WAIT, d)).toBeUndefined()
  expect(woken(t0 + 2 * MIN + WAIT, d)?.text).not.toContain('The bread is finished.')
})

it('the reports of two managers come as one, with the oldest', () => {
  const { board, d, m, woken } = reporting()
  const s = manager('Shop', first('d'))
  board.nodes.push(s, job('Shop'))
  keepAnswer(s, 'We sell.', t0 - 60 * MIN)
  s.result!.seen = ['d']
  keepAnswer(m, 'The bread is finished.', t0)
  keepAnswer(s, 'Ten loaves are sold.', t0 + 2 * MIN)
  const pending = woken(t0 + WAIT, d)!
  expect(pending.text).toContain('The bread is finished.')
  expect(pending.text).toContain('Ten loaves are sold.')
  pending.sent(t0 + WAIT)
  expect(woken(t0 + 2 * MIN + WAIT, d)).toBeUndefined()
})

it.each([
  ['it asks', (m: Chat) => keepAnswer(m, 'One tray is in. Is that enough?', t0)],
  ['a job has failed', (m: Chat) => keepAnswer(m, 'The bread is done.\n\n- The cake failed.', t0)],
  [
    'the one above spoke to it',
    (m: Chat) => {
      says(m, 'How far?', t0 - 1000)
      keepAnswer(m, 'One tray is in.', t0)
    }
  ],
  [
    'the person spoke to it',
    (m: Chat) => {
      m.task = { state: 'open', at: t0 }
      says(m, 'How far?', t0 - 1000, PERSON)
      keepAnswer(m, 'One tray is in.', t0)
    }
  ],
  [
    'it hands in with its build',
    (m: Chat) => keepHandedIn(m, 'The bread is finished.\nBuilt in 1.', t0)
  ],
  [
    'it was stopped',
    (m: Chat) => {
      keepAnswer(m, 'One tray is in.', t0)
      m.event = { text: 'stopped before finishing.', at: t0 }
    }
  ]
] as [string, (m: Chat) => void][])('a manager wakes the one above at once when %s', (_, act) => {
  const { d, m, woken } = reporting()
  act(m)
  expect(woken(t0 + SOON, d)).toBeDefined()
})

it('a manager that passes on what a helper wrote to it by itself waits like any report', () => {
  const { d, m, woken } = reporting()
  m.addressed = true
  keepAnswer(m, 'Ana has two trays in.', t0)
  expect(woken(t0 + SOON, d)).toBeUndefined()
  expect(woken(t0 + WAIT, d)).toBeDefined()
})

it('the first answer of a manager is the reply to its order', () => {
  const { d, m, woken } = baking()
  keepAnswer(m, 'I begin with the bread.', t0)
  expect(woken(t0 + SOON, d)).toBeDefined()
})

it('a report waits no longer once nothing of the manager runs any more', () => {
  const { d, m, h, oven, woken } = reporting()
  keepAnswer(m, 'The bread is finished.', t0)
  expect(woken(t0 + SOON, d)).toBeUndefined()
  for (const c of [oven, h]) {
    Object.assign(c, { state: 'Done', retired: true, archived: true, end: t0 + SOON })
  }
  expect(woken(t0 + 2 * SOON, d)?.text).toContain('The bread is finished.')
})

it('a stop of one agent, or a reminder, takes along what waits', () => {
  for (const wake of [
    (d: Chat) => Object.assign(d, { news: ['Shop: closed.'], newsWakes: ['Shop: closed.'] }),
    (d: Chat) => Object.assign(d, { reminder: 'Your list has free rows.' })
  ]) {
    const { d, m, woken } = reporting()
    keepAnswer(m, 'The bread is finished.', t0)
    wake(d)
    const pending = woken(t0 + SOON, d)!
    expect(pending.text).toContain('The bread is finished.')
    pending.sent(t0 + SOON)
    expect(woken(t0 + WAIT + MIN, d)).toBeUndefined()
  }
})

it('a report wakes the one above its manager only', () => {
  const { board, d, m, woken } = reporting()
  const sub = manager('Oven room', { ...first('Bakery'), parent: 'Bakery' })
  board.nodes.push(sub)
  keepAnswer(sub, 'We heat.', t0 - 60 * MIN)
  sub.result!.seen = ['Bakery', 'd']
  keepAnswer(sub, 'The oven is hot.', t0)
  expect(woken(t0 + WAIT, m)?.text).toContain('The oven is hot.')
  expect(woken(t0 + WAIT, d)).toBeUndefined()
})

it('what a helper said is told when it is stopped while that waits, all of it and once', () => {
  const { m, h, oven, woken } = baking()
  keepAnswer(h, 'Tray one is in.', t0)
  keepAnswer(h, 'Tray two is in.', t0 + 5000)
  expect(woken(t0 + SOON + 5000)).toBeUndefined()
  // What worker-stop leaves behind.
  Object.assign(oven, { state: 'Stopped', archived: true })
  Object.assign(h, { state: 'Stopped', line: 'Closed', archived: true, end: t0 + SOON + 5000 })
  const pending = woken(t0 + SOON + 6000)!
  expect(pending.text.split('\n- ')).toHaveLength(3)
  expect(pending.text).toContain('Tray one is in.')
  expect(pending.text).toContain('Tray two is in.')
  // Nobody reads that a stopped helper is through with its task.
  expect(pending.text).not.toContain('finished')
  pending.sent(t0 + SOON + 6000)
  expect(woken(t0 + SOON + 7000)).toBeUndefined()
  const f = { hook_event_name: 'UserPromptSubmit', delivered: (cb) => cb(true) } as Hook
  expect(turnHooks(world(m, h).board, m).start(f) ?? '').not.toContain('Tray')
})

/** What worker-remove.ts leaves behind. */
const taken = { state: 'Stopped', archived: true, kept: false, removed: true } as const

it('what a manager said is told when it is removed while that waits, all of it and once', async () => {
  const d = manager('Chief', { parent: null, ...first(PERSON) })
  const m = manager('Bakery', { parent: 'Chief', ...first('Chief') })
  // Closed long ago, read by the manager and never by the one above.
  const old = Array.from({ length: 40 }, (_, i) =>
    chat(`Old ${i}`, 'Bakery', {
      state: 'Done',
      archived: true,
      result: { text: `Old bread ${i}`, at: t0 - 1e6 + i, seen: ['Bakery'] }
    })
  )
  const w = world(d, m, job('Bakery'), ...old)
  m.result = { text: 'The order.', at: t0 - 1e6, seen: ['Chief'] }
  const long = `Cake is ready. ${'All of them are iced. '.repeat(60)}And this is the end.`
  keepAnswer(m, 'Bread is ready.', t0)
  keepAnswer(m, long, t0 + 5000)
  expect(pendingFor(w.board, d, t0 + SOON + 5000)).toBeUndefined()
  Object.assign(m, taken)
  const pending = pendingFor(w.board, d, t0 + SOON + 6000)!
  expect(pending.text.split('\n- ')).toHaveLength(3)
  expect(pending.text).toContain('Bread is ready.')
  expect(pending.text).toContain('Cake is ready.')
  expect(pending.text).not.toMatch(/Old bread|not handed in|finished/)
  // The command the notice names shows all of it.
  const full = await teamOne(w.board, d, 'Bakery', '/')
  expect(full.result?.answer).toBe(long)
  expect(full.earlier?.map((a) => a.answer)).toEqual(['Bread is ready.'])
  pending.sent(t0 + SOON + 6000)
  expect(pendingFor(w.board, d, t0 + SOON + 7000)).toBeUndefined()
})

it('the name of one that handed in is not taken over by one that was removed later', async () => {
  const d = manager('Chief', { parent: null, ...first(PERSON) })
  const done = chat('Map', 'Chief', { state: 'Done', archived: true })
  done.result = { text: 'The map is drawn.', at: t0 }
  const later = { ...manager('Map', { parent: 'Chief' }), id: 'second map', ...taken }
  later.result = { text: 'Not what was asked for.', at: t0 + 5000 }
  const { board } = world(d, done, later)
  expect((await teamOne(board, d, 'Map', '/')).result?.answer).toBe('The map is drawn.')
})

it('of a manager removed with nothing waiting, or from before this rule, nothing comes up', () => {
  const d = manager('Chief', { parent: null, ...first(PERSON) })
  const read = manager('Bakery', { parent: 'Chief', ...first('Chief') })
  const before = manager('Mill', { parent: 'Chief', ...first('Chief') })
  const w = world(d, read, before, job('Bakery'), job('Mill'))
  keepAnswer(read, 'Bread is ready.', t0)
  read.result!.seen = ['Chief']
  keepAnswer(before, 'Flour is ready.', t0)
  delete before.result!.alone
  Object.assign(read, taken)
  Object.assign(before, taken)
  expect(pendingFor(w.board, d, t0 + SOON)).toBeUndefined()
})

it('nothing old comes up again of a helper stopped by hand', () => {
  const { h, woken } = baking()
  keepAnswer(h, 'Tray one is in.', t0)
  // Kept by an app from before this rule.
  delete h.result!.alone
  Object.assign(h, { state: 'Stopped', archived: true })
  expect(woken(t0 + SOON)).toBeUndefined()
})

it.each([
  'The door is blocked.',
  'Two trays failed.',
  'The oven stopped.',
  'The shop refused the flour.',
  'The mixer is broken.',
  'I cannot go on.',
  'I can’t go on.',
  'I could not open the door.',
  'The error is back.',
  'The key was denied.',
  'That is not possible.',
  'The door is stuck.',
  'The cake needs sugar.',
  'I am waiting for you.',
  'It waits for the owner.',
  'It waits for Mira to say yes.',
  'Warning: the oven is hot.',
  '**BLOCKED**: no flour',
  'Tray two didn’t pass.',
  'Tray two did not pass.',
  'The tests are red.',
  "The oven isn't working.",
  "The mixer won't start.",
  'The server is down.',
  'The disk is full.',
  'The usage limit is reached.',
  'I ran out of flour.',
  'The login expired.',
  'There is a conflict in the recipe.',
  'An exception came up.',
  'It ended with exit code 1.',
  'The check says NOT OK.',
  'I can no longer go on.',
  'The oven halted.',
  'The cake is on hold.',
  'Please choose a colour.',
  'Let me know which one.',
  'Careful with the oven.',
  'A tray is missing.',
  'The recipe is lost.',
  'That is wrong.'
])('these words are trouble: %s', (text) => expect(troubled(text)).toBe(true))

it.each(['Tray one is in the oven.', 'I wait for the oven.', 'The way is unblocked.', 'Noted.'])(
  'these are not: %s',
  (text) => expect(troubled(text)).toBe(false)
)

it('thirteen waiting answers never push out the one that wakes', () => {
  const m = manager('Bakery')
  const many = Array.from({ length: 13 }, (_, i) => chat(`h${i}`, 'Bakery', open))
  const last = chat('Bo', 'Bakery', open)
  const w = world(m, ...many, ...many.map((h) => job(h.id)), last)
  many.forEach((h) => keepAnswer(h, `Tray of ${h.name} is in.`, t0))
  keepHandedIn(last, 'The shop is swept.', t0 + 1000)
  const pending = pendingFor(w.board, m, t0 + SOON)!
  expect(pending.text).toContain('The shop is swept.')
  pending.sent(t0 + SOON)
  // What had no room is still there for the next turn.
  expect(pendingFor(w.board, m, t0 + WAIT)!.text.split('\n- ')).toHaveLength(3)
})

it('an answer that waited and was handed over but not shown goes again', async () => {
  const { board, m, h, woken } = baking()
  keepAnswer(h, 'Tray one is in.', t0)
  woken(t0 + WAIT)!.sent(t0 + WAIT)
  m.end = t0 + WAIT + MIN
  // This file is no chat that shows it.
  await check(board, m, __filename, t0 + 2 * WAIT)
  expect(m.owed).toHaveLength(1)
})
