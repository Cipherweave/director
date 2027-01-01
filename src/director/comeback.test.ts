// The way through the app's own session code: what stood in the file is read, marked and opened.
// Only the programs, the check of the helper, the disk reading and the clock are stand-ins.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { fake, node, reopened, start, by, prompt } from './comeback-fixture'
import { expectAll, inOrder, lookAgain } from './comeback'
import { critical } from './signals'
import { resume } from './resume'
import { rest } from './setup'
import { saveBoard, type View } from './shared'
import { rowTime, totalTime } from '../shared/agent-map/layers'
import { renderToStaticMarkup } from 'react-dom/server'
import { createElement } from 'react'
import { Rows } from '../../design/agent-map/Rows'
import { mapBoard } from './board'
import { Condition } from './Condition'
import { programScreen } from './program-screen'
import { asks, box } from './resume-question-fixture'

beforeEach(() => {
  vi.useFakeTimers()
  process.env.APP_BUILD_STAMP = 'same'
  Object.assign(fake, { starts: [], asked: [], helper: '', have: ['claude'] })
})
afterEach(() => {
  vi.useRealTimers()
})

describe('opening the app', () => {
  it('brings a team at rest back and says nothing to anyone', async () => {
    const view = reopened([
      node('Director', null),
      node('Garden', 'Director'),
      node('Pond', 'Garden', { task: { state: 'handed in', at: 1 } })
    ])
    const { done } = await start([view])
    // From the first picture on nobody is paused.
    expect(view.board.nodes.map((n) => [n.state, n.line])).toEqual(
      Array.from({ length: 3 }, () => ['Starting', 'Opening'])
    )
    await vi.advanceTimersByTimeAsync(60000)
    expect(await done).toBe(3)
    expect(fake.starts.map((s) => [s.id, s.resume])).toEqual([
      ['Director', 'chat-director'],
      ['Garden', 'chat-garden'],
      ['Pond', 'chat-pond']
    ])
    ;['Director', 'Garden', 'Pond'].forEach(prompt)
    await vi.advanceTimersByTimeAsync(120000)
    expect(fake.asked).toEqual([])
    expect(view.board.nodes.flatMap((n) => [n.queued, n.coming]).filter(Boolean)).toEqual([])
    expect(view.setupNotice).toBeUndefined()
  })

  it.each(['claude', 'codex'] as const)(
    'reopens a paused %s Director silently and leaves its paused team alone',
    async (agent) => {
      fake.have = [agent]
      const held = { agent, state: 'Paused', held: true } as const
      const view = reopened([
        node('Luna', null, { ...held, messages: [{ from: 'You', text: '花を描く', at: 1 }] }),
        node('Jardín', 'Luna', { ...held, kept: true }),
        node('花', 'Jardín', { ...held, cut: true })
      ])
      const { done } = await start([view])
      const director = by(view, 'Luna')
      expect([director.state, director.held]).toEqual(['Starting', undefined])
      await vi.advanceTimersByTimeAsync(60000)
      expect(await done).toBe(1)
      expect(fake.starts.map((s) => [s.id, s.resume, s.prompt])).toEqual([
        ['Luna', 'chat-luna', '']
      ])
      prompt('Luna')
      await vi.advanceTimersByTimeAsync(60000)
      expect([director.state, director.ready, director.messages[0].text]).toEqual([
        'Idle',
        true,
        '花を描く'
      ])
      expect(fake.asked).toEqual([])
      expect(view.board.nodes.slice(1).map((n) => [n.state, n.held])).toEqual([
        ['Paused', true],
        ['Paused', true]
      ])
    }
  )

  it('reopens the Director through saved resource holds and legacy ending states', async () => {
    const cases = [
      { rest: { at: 1, why: 'memory' as const, words: 'Low memory' } },
      { rest: { at: 1, why: 'limits' as const, words: 'Plan limit' } },
      { interactive: false, state: 'Failed' as const },
      { interactive: false, state: 'Done' as const }
    ]
    for (const saved of cases) {
      fake.starts = []
      const view = reopened([
        node('Director', null, { state: 'Paused', held: true, ...saved }),
        node('Garden', 'Director', { state: 'Paused', held: true })
      ])
      const { done } = await start([view])
      await vi.advanceTimersByTimeAsync(10000)
      expect(await done).toBe(1)
      expect(fake.starts.map((s) => [s.id, s.resume, s.prompt])).toEqual([
        ['Director', 'chat-director', '']
      ])
      expect([by(view, 'Garden').state, by(view, 'Garden').held]).toEqual(['Paused', true])
      expect(fake.asked).toEqual([])
    }
  })

  it('opens a manually stopped chat without a terminal or a new turn', async () => {
    const view = reopened([
      node('Root', null, { interactive: false, held: true, state: 'Stopped' })
    ])
    const { done } = await start([view])
    await vi.advanceTimersByTimeAsync(10000)
    expect(await done).toBe(1)
    expect(fake.starts.map((s) => [s.resume, s.prompt])).toEqual([['chat-root', '']])
    expect([by(view, 'Root').state, by(view, 'Root').coming, fake.asked]).toEqual([
      'Idle',
      undefined,
      []
    ])
  })

  it('opens at rest also where work was cut off, and leaves what the person paused', async () => {
    const view = reopened([
      node('Director', null, { state: 'Working' }),
      node('Garden', 'Director', { state: 'Waiting for you', question: true }),
      node('Kitchen', 'Director', { state: 'Paused', held: true, cut: true }),
      node('Cellar', 'Director', { archived: true }),
      node('Attic', 'Director', { away: 5 })
    ])
    const { done } = await start([view])
    await vi.advanceTimersByTimeAsync(60000)
    await done
    expect(fake.starts.map((s) => s.id)).toEqual(['Director', 'Garden', 'Attic'])
    expect(fake.starts[2].resume).toBe('chat-attic')
    prompt('Director')
    prompt('Garden')
    prompt('Attic')
    expect(fake.asked).toEqual([])
    const kitchen = by(view, 'Kitchen')
    expect([kitchen.state, kitchen.line, kitchen.held]).toEqual(['Paused', '', true])
  })

  it('ended again while it still opens: the next start opens each once, at rest', async () => {
    const view = reopened([
      node('Director', null, { state: 'Working' }),
      node('Garden', 'Director', { state: 'Working' })
    ])
    await start([view])
    await vi.advanceTimersByTimeAsync(100)
    // The Director was launched; the other one had not had its turn.
    expect(fake.starts.map((s) => s.id)).toEqual(['Director'])
    const next = reopened(view.board.nodes)
    fake.starts = []
    const { done } = await start([next])
    await vi.advanceTimersByTimeAsync(60000)
    await done
    prompt('Director')
    prompt('Garden')
    expect(fake.asked).toEqual([])
  })

  it('types no saved word of the app itself, whatever a version before had left', async () => {
    fake.have = []
    const view = reopened([
      node('Luna', null, {
        state: 'Paused',
        held: true,
        cut: true,
        outgoing: { from: 'Director app', text: 'Continue the work' }
      })
    ])
    const { tabs, done } = await start([view])
    expect(await done).toBe(0)
    const n = by(view, 'Luna')
    expect([n.state, n.line, n.cut]).toEqual([
      'Paused',
      'Claude was not found on this computer.',
      true
    ])
    fake.have = ['claude']
    expect(await lookAgain(view, n, tabs[0].host.preflight, () => undefined)).toBe(true)
    resume(n, tabs[0].host)
    prompt('Luna')
    expect([n.queued, fake.asked]).toEqual([undefined, []])
  })

  it('one that stays blank for long is slow, not lost, and stands at its prompt later', async () => {
    const view = reopened([node('Director', null)])
    const { done } = await start([view])
    await vi.advanceTimersByTimeAsync(10000)
    await done
    const n = by(view, 'Director')
    fake.starts[0].receive({ screenState: 'timeout' })
    expect([n.state, n.line, n.coming]).toEqual(['Starting', 'Slow to open', 'opens'])
    prompt('Director')
    expect([n.state, n.coming]).toEqual(['Idle', undefined])
  })

  it('keeps even an empty saved chat when its first reopen is rejected', async () => {
    const view = reopened([node('Director', null, { messages: [] })], { draft: true })
    const { done } = await start([view])
    await vi.advanceTimersByTimeAsync(10000)
    await done
    fake.starts[0].receive({ failure: 'It exited with code 1.', rejected: true })
    expect(fake.starts.map((s) => s.resume)).toEqual(['chat-director'])
    expect(by(view, 'Director').conversation).toBe('chat-director')
    expect(by(view, 'Director').state).toBe('Paused')
  })

  it.each(['claude', 'codex'] as const)(
    'keeps a rejected %s chat through another restart',
    async (agent) => {
      fake.have = [agent]
      const view = reopened([node('Director', null, { agent, state: 'Working' })])
      const { done, tabs } = await start([view], 'before-update')
      await vi.advanceTimersByTimeAsync(10000)
      await done
      fake.starts[0].receive({ failure: 'It exited with code 1.', rejected: true })
      const n = by(view, 'Director')
      expect(n.conversation).toBe('chat-director')
      expect(n.messages[0]).toMatchObject({ from: 'You', text: 'Hello' })
      expect(fake.starts.map((s) => s.resume)).toEqual(['chat-director'])
      expect(fake.asked).toEqual([])
      const saved = reopened(view.board.nodes)
      tabs[0].host.close(n)
      const next = await start([saved])
      await vi.advanceTimersByTimeAsync(60000)
      await next.done
      expect(fake.starts.map((s) => s.resume)).toEqual(['chat-director', 'chat-director'])
      prompt('Director')
      expect(fake.asked).toEqual([])
      expect(by(saved, 'Director').conversation).toBe('chat-director')
    }
  )
})

it('one that ended at once says why and opens again at the next try', async () => {
  const view = reopened([node('Director', null, { state: 'Working' })])
  const { done, tabs } = await start([view])
  await vi.advanceTimersByTimeAsync(10000)
  await done
  fake.starts[0].receive({ failure: 'Claude could not reach the internet.' })
  const n = by(view, 'Director')
  expect(n.state).toBe('Paused')
  expect(n.end).toBe(Date.now())
  expect(n.line).toContain('Claude could not reach the internet.')
  resume(n, tabs[0].host)
  prompt('Director')
  expect(fake.asked).toEqual([])
})

describe('the order', () => {
  it('submits the next owner even while the Director waits', async () => {
    const view = reopened([node('Director', null), node('Garden', 'Director')])
    const { done } = await start([view], 'before-update')
    await vi.advanceTimersByTimeAsync(1)
    fake.starts[0].receive({
      keeper: { state: 'waiting', short: 'memory', since: 1, checked: false }
    })
    expect(by(view, 'Director')).toMatchObject({
      state: 'Starting',
      line: expect.stringContaining('Waiting for free memory')
    })
    await vi.advanceTimersByTimeAsync(15000)
    expect(await done).toBe(2)
    expect(fake.starts.map((s) => s.id)).toEqual(['Director', 'Garden'])
  })

  it('opens the shown Director, selected chat and all other shown chats before hidden tabs', () => {
    const one = reopened([
      node('A', null, { held: true }),
      node('A manager', 'Director'),
      node('A helper', 'A manager')
    ])
    const two = reopened(
      [
        node('B', null, { held: true }),
        node('B manager', 'Director'),
        node('B helper', 'B manager')
      ],
      {
        selected: 'B manager'
      }
    )
    const tabs = [one, two].map((view) => {
      expectAllPaused(view)
      return { view, host: {} as never }
    })
    expect(inOrder(tabs, two).map((x) => x.n.id)).toEqual([
      'B',
      'B manager',
      'B helper',
      'A',
      'A manager',
      'A helper'
    ])
  })
  it('opens nothing more once the app closes', async () => {
    const view = reopened([node('Director', null), node('Garden', 'Director')])
    let over = false
    const { done } = await start([view], undefined, () => over)
    await vi.advanceTimersByTimeAsync(100)
    over = true
    await vi.advanceTimersByTimeAsync(30000)
    expect([await done, fake.starts.length]).toEqual([1, 1])
  })
})

describe('when it cannot open', () => {
  it.each([
    ['no program', { have: [] as string[] }, {}, 'Claude was not found on this computer.'],
    ['no helper', { helper: 'It did not start.' }, {}, 'It did not start.'],
    [
      'no folder',
      {},
      { folder: '/tmp/no such folder' },
      'The folder /tmp/no such folder is not there any more.'
    ]
  ])(
    '%s: the plain reason, and Try again goes on with the work',
    async (_n, broken, extra, why) => {
      Object.assign(fake, broken)
      const view = reopened([node('Director', null, { state: 'Working' })], extra)
      const { done, tabs } = await start([view])
      await vi.advanceTimersByTimeAsync(10000)
      await done
      const n = by(view, 'Director')
      expect([n.state, n.line, n.coming, fake.starts.length]).toEqual(['Paused', why, undefined, 0])
      const again = () => lookAgain(view, n, tabs[0].host.preflight, () => undefined)
      expect([await again(), n.line]).toEqual([false, why])
      // It is there again.
      Object.assign(fake, { have: ['claude'], helper: '' })
      view.folder = process.cwd()
      expect([await again(), n.cut]).toEqual([true, true])
    }
  )
})

it('reports the failed recovery after a version change', async () => {
  vi.mocked(critical).mockClear()
  process.env.APP_BUILD_STAMP = 'new'
  fake.helper = 'A private error from the helper.'
  const view = reopened([node('Director', null, { state: 'Working' })])
  const { done } = await start([view], 'old')
  await vi.advanceTimersByTimeAsync(10000)
  expect(await done).toBe(0)
  expect(critical).toHaveBeenCalledExactlyOnceWith('update recovery failed', 'comeback')
})

it('after an update it says how many came back', async () => {
  process.env.APP_BUILD_STAMP = 'new'
  const view = reopened([node('Director', null), node('Garden', 'Director')])
  const { done } = await start([view], 'old')
  await vi.advanceTimersByTimeAsync(30000)
  await done
  expect([view.setupNotice, view.build]).toEqual(['Updated. 2 agents open again.', 'new'])
})

function expectAllPaused(view: View) {
  view.board.nodes.forEach((n) => (n.state = 'Paused'))
  expectAll(view)
}

it('an order of an older save that never went in waits for the person', () => {
  const view = reopened([
    node('Director', null),
    node('Queued', 'Director', {
      state: 'Starting',
      conversation: undefined,
      deferred: { text: 'Original assignment', returning: false, files: [] },
      task: {
        state: 'open',
        at: 1,
        wish: {
          text: 'Original assignment',
          spec: 'Original assignment',
          from: 'Director'
        }
      }
    })
  ])
  rest(view)
  const n = view.board.nodes[1]
  expect(n.task?.waits).toBeUndefined()
  expect(n.deferred?.text).toBe('Original assignment')
  expect([n.state, n.held]).toEqual(['Paused', true])
})

it('a working helper keeps its task, its progress note and its checklist item through a close', () => {
  const view = reopened([
    node('Director', null),
    node('Garden', 'Director', { state: 'Working' }),
    node('Pond', 'Garden', {
      state: 'Working',
      task: { state: 'open', at: 1 },
      progress: { done: ['dug'], next: 'fill it', blockers: [], at: 5 }
    })
  ])
  view.board.areas = [
    {
      name: 'Water',
      manager: 'Garden',
      checks: [{ text: 'Fill the pond', state: 'doing', assignee: 'Pond' }]
    }
  ] as never
  const saved = JSON.parse(
    JSON.stringify({ ...view, board: { ...view.board, areas: view.board.areas } })
  )
  rest(saved)
  const pond = saved.board.nodes[2]
  expect(pond.task.state).toBe('open')
  expect(pond.progress.next).toBe('fill it')
  expect(saved.board.areas[0].checks[0].assignee).toBe('Pond')
})

it('saved managers and helpers that ran on the app interface come back in a terminal', async () => {
  const { rest } = await import('./setup')
  const view = reopened(
    [
      node('Director', null, { interactive: true }),
      node('Garden', 'Director', { interactive: false, kept: true }),
      node('Pond', 'Garden', { interactive: false, agent: 'codex', state: 'Working' }),
      node('Shed', 'Garden', { interactive: false, state: 'Idle' })
    ],
    { settings: {} as View['settings'] }
  )
  rest(view)
  const [, garden, pond, shed] = view.board.nodes
  expect([garden, pond, shed].map((n) => n.interactive)).toEqual([true, true, true])
  // Each keeps its chat, and only the one cut off mid turn is to be told to go on.
  expect([garden, pond, shed].map((n) => n.conversation)).toEqual([
    'chat-garden',
    'chat-pond',
    'chat-shed'
  ])
  expect([garden.state, pond.state, shed.state]).toEqual(['Paused', 'Paused', 'Paused'])
  expect([garden.cut, pond.cut, shed.cut].map((c) => !!c)).toEqual([false, true, false])
})

it('one saved before its program had a chat keeps its task for the start', async () => {
  const { rest } = await import('./setup')
  const view = reopened(
    [
      node('Director', null),
      node('Pond', 'Director', {
        interactive: false,
        conversation: undefined,
        state: 'Working',
        task: { state: 'open', at: 0, wish: { spec: 'Fill the pond', text: 'Fill', from: 'You' } }
      })
    ],
    { settings: {} as View['settings'] }
  )
  rest(view)
  expect(view.board.nodes[1].deferred).toEqual({
    text: 'Fill the pond',
    returning: false,
    files: []
  })
})

it('a manager loses the task an old version left on it, a helper keeps its own', async () => {
  const { rest } = await import('./setup')
  const wish = { spec: 'Water it', text: 'Water it', from: 'You' }
  const view = reopened([
    node('Director', null),
    node('Garden', 'Director', { kept: true, task: { state: 'open', at: 1 } }),
    node('Shed', 'Director', {
      kept: true,
      task: { state: 'open', at: 1, waits: { for: 'room', since: 1 }, wish }
    }),
    node('Pond', 'Garden', { task: { state: 'open', at: 1 } })
  ])
  rest(view)
  const [, garden, shed, pond] = view.board.nodes
  expect([garden.task, shed.task, pond.task?.state]).toEqual([undefined, undefined, 'open'])
  // An order that had not gone in yet is kept.
  expect(shed.deferred?.text).toContain('Water it')
})

it('with Real terminal off, saved helpers keep the way they ran', async () => {
  const { rest } = await import('./setup')
  const view = reopened(
    [node('Director', null), node('Pond', 'Director', { interactive: false })],
    { settings: { realTerminal: false } as View['settings'] }
  )
  rest(view)
  expect(view.board.nodes[1].interactive).toBe(false)
})

it('keeps the terminals of step 1: every saved terminal agent stays in a terminal', async () => {
  const { rest } = await import('./setup')
  const view = reopened([
    node('Director', null, { interactive: true }),
    node('Garden', 'Director', { interactive: true, kept: true }),
    node('Pond', 'Garden', { interactive: true })
  ])
  rest(view)
  expect(view.board.nodes.map((n: { interactive?: boolean }) => n.interactive)).toEqual([
    true,
    true,
    true
  ])
})

it('the time on a row goes on after a pause and a reopening, and starts at zero with /clear', async () => {
  const now = Date.now()
  const view = reopened([
    node('Director', null, { worked: 9_000_000, workedBefore: 8_000_000 }),
    node('Garden', 'Director', { worked: 5_000_000, held: true, state: 'Paused' }),
    // Reloaded an hour ago by a version that did not note its time then.
    node('Pond', 'Garden', { worked: 72_000_000, swapped: now - 3_600_000 })
  ])
  await start([view])
  await vi.advanceTimersByTimeAsync(60000)
  const [director, garden, pond] = view.board.nodes
  expect(rowTime(pond, now)).toBe(3_600_000)
  expect([rowTime(director, now), rowTime(garden, now)]).toEqual([1_000_000, 5_000_000])
  fake.starts[0].receive({ conversation: 'chat-second', context: 0, cleared: true })
  expect(rowTime(director, Date.now())).toBe(0)
  expect(totalTime(director, Date.now())).toBeGreaterThanOrEqual(9_000_000)
  expect(rowTime(garden, now)).toBe(5_000_000)
})

it('shows the old chat question on the map only when the choice of the app changes nothing', async () => {
  const view = reopened([node('Director', null)])
  await start([view], 'before-update')
  await vi.advanceTimersByTimeAsync(100)
  const [{ receive, resume, prompt }] = fake.starts
  expect([resume, prompt]).toEqual(['chat-director', ''])
  const keys = vi.fn()
  const besideChat = () =>
    renderToStaticMarkup(
      createElement(Condition, {
        node: by(view, 'Director'),
        quiet: false,
        opening: false,
        open: () => {}
      })
    )
  const guard = programScreen(
    prompt,
    receive,
    keys,
    () => false,
    () => {},
    'claude'
  )
  const show = async (screen: string) => {
    guard.feed(Buffer.from(`\x1b[2J\x1b[H${screen}`))
    await vi.advanceTimersByTimeAsync(3100)
  }
  const row = () =>
    renderToStaticMarkup(
      createElement(Rows, {
        nodes: mapBoard(view.board, Date.now()).nodes,
        selected: 'Director',
        now: Date.now(),
        select: () => {}
      })
    )
  try {
    await show('Opening the saved chat')
    await show('\x1b[22;1H✻ Restoring… · esc to interrupt')
    expect(row()).toContain('data-mark="working"')
    await show(asks())
    await vi.advanceTimersByTimeAsync(120000)
    expect(row()).toContain('Waiting for you')
    expect(row()).toContain('>Resume chat?</span>')
    expect(row()).toContain('from a summary, or in full')
    expect(besideChat()).toContain('from a summary, or in full')
    expect(keys.mock.calls).toEqual([[{ data: '2' }]])
    expect(fake.asked).toEqual([])
    guard.send({ action: 'input', text: '\r' })
    await show(box())
    expect(row()).not.toContain('Waiting for you')
    expect(row()).not.toContain('Resume chat?')
    expect(besideChat()).not.toContain('Resume chat?')
    expect(row()).toContain('data-state="Idle"')
    expect(keys.mock.calls).toEqual([[{ data: '2' }], [{ data: '\r' }]])
  } finally {
    guard.close()
  }
})

it.each(['old', 'same', undefined])(
  'continues only interrupted chats on build change from %s',
  async (before) => {
    fake.have = ['claude', 'codex']
    const view = reopened([
      node('Director', null, { state: 'Working' }),
      node('Garden', 'Director', { state: 'Working' }),
      node('Pond', 'Director', { state: 'Working', agent: 'codex' }),
      node('Shed', 'Director'),
      node('Cellar', 'Director', { state: 'Paused', held: true, cut: true })
    ])
    const { done, tabs } = await start([view], before)
    await vi.advanceTimersByTimeAsync(60000)
    expect(await done).toBe(4)
    expect(resume(by(view, 'Cellar'), tabs[0].host)).toBe(true)
    await vi.advanceTimersByTimeAsync(60000)
    expect(fake.starts.map(({ id, continueTurn }) => [id, !!continueTurn])).toEqual([
      ['Director', before === 'old'],
      ['Garden', before === 'old'],
      ['Pond', before === 'old'],
      ['Shed', false],
      ['Cellar', false]
    ])
  }
)

it('opens an explicitly paused Director without continuing its turn after an update', async () => {
  const view = reopened([node('Director', null, { state: 'Paused', held: true, cut: true })])
  const { done } = await start([view], 'old')
  await vi.advanceTimersByTimeAsync(10000)
  expect(await done).toBe(1)
  expect(fake.starts[0].continueTurn).toBeFalsy()
})

const waiting = { state: 'waiting', short: 'windows memory', since: 1, checked: false }

it('keeps a restored chat Starting until its owner reports running', async () => {
  const view = reopened([node('Director', null, { interactive: false })])
  const { tabs } = await start([view])
  await vi.advanceTimersByTimeAsync(15000)
  const n = by(view, 'Director')
  fake.starts[0].receive({ keeper: waiting })
  expect(n).toMatchObject({
    state: 'Starting',
    line: expect.stringContaining('Waiting for free Windows memory')
  })
  expect(mapBoard(view.board, Date.now()).nodes[0].line).toBe(n.line)
  expect(saveBoard(view.board).nodes[0].keeper).toBeUndefined()
  fake.starts[0].receive({ keeper: { ...waiting, state: 'starting', checked: true } })
  fake.starts[0].receive({ keeper: { ...waiting, state: 'running', checked: true } })
  expect(n).toMatchObject({ state: 'Idle', line: 'Ready' })
  tabs[0].host.close(n)
})

it('ends the old owner and replaces it once when the person presses Start anyway', async () => {
  const view = reopened([node('Director', null, { interactive: false })])
  const { tabs } = await start([view])
  await vi.advanceTimersByTimeAsync(15000)
  const { host } = tabs[0]
  const n = by(view, 'Director')
  const original = fake.starts[0]
  original.receive({ keeper: waiting })
  await host.startAnyway(n)
  expect(fake.starts).toHaveLength(1)
  host.close(n)
  n.manualStart = true
  n.deferred = undefined
  host.launch(n, 'Read the draft')
  const first = fake.starts[1]
  first.receive({ keeper: waiting })
  await Promise.all([host.startAnyway(n), host.startAnyway(n)])
  expect(first.stop).toHaveBeenCalledOnce()
  expect(fake.starts).toHaveLength(3)
  expect(fake.starts[2]).toMatchObject({
    startAnyway: true,
    prompt: expect.stringContaining('Read the draft')
  })
  fake.starts[2].receive({ keeper: { ...waiting, state: 'running' } })
  expect(mapBoard(view.board, Date.now()).nodes[0].line).toContain('not checked')
  host.close(n)
})

it('clears a waiting chat when its owner exits before starting the program', async () => {
  const view = reopened([node('Director', null)])
  const { tabs } = await start([view])
  await vi.advanceTimersByTimeAsync(15000)
  const n = by(view, 'Director')
  fake.starts[0].receive({ keeper: waiting })
  fake.starts[0].receive({ failure: 'Owner exited' })
  expect(tabs[0].host.clients.has(n.id)).toBe(false)
  expect(n).toMatchObject({ state: 'Paused', line: expect.stringContaining('Owner exited') })
  expect(n.keeper).toBeUndefined()
})

it.each(['pause', 'close'] as const)('%s stops an owner while it waits', async (action) => {
  const view = reopened([node('Director', null), node('Garden', 'Director')])
  const { tabs } = await start([view])
  await vi.advanceTimersByTimeAsync(15000)
  const { host } = tabs[0]
  const n = by(view, 'Garden')
  const owner = fake.starts[1]
  owner.receive({ keeper: waiting })
  if (action === 'pause') await host.team.control.person(n, 'pause')
  else host.close(n)
  expect(owner.stop).toHaveBeenCalledOnce()
  expect(host.clients.has(n.id)).toBe(false)
  expect(n.keeper).toBeUndefined()
  owner.receive({ keeper: waiting })
  expect(n.keeper).toBeUndefined()
})
