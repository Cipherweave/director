import { outputOf } from './hook-answer-fixture'
// The whole way inside the app: the hosts of all agents go silent at once, Ubuntu does not answer
// twice, then it does. Only the programs, the check of Ubuntu and the clock are stand-ins.
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { randomUUID } from 'node:crypto'
import type { Turns } from './hooks'

type Start = { id: string; resume?: string; receive: (e: object) => void; turns: Turns }
const fake = vi.hoisted(() => {
  process.env.DIRECTOR_MAP_ROOT ??= '/demo/data'
  return { starts: [] as Start[], answers: [] as boolean[], tries: 0 }
})
vi.mock('./signals', () => ({
  recorder: () => () => undefined,
  audit: () => undefined,
  configureSignals: () => undefined,
  claudeContextEnabled: () => false,
  helperDiagnostic: () => undefined,
  hookName: (name: string) => name
}))
vi.mock('./runtime', async (original) => ({
  ...(await original<object>()),
  windows: true,
  discover: async (v: object) => Object.assign(v, { available: ['claude'] })
}))
vi.mock('./first-run', () => ({ ubuntuInstalled: async () => true }))
vi.mock('./commands', async (original) => ({
  ...(await original<object>()),
  verify: () => undefined,
  preflight: async () => {
    fake.tries++
    if (!(fake.answers.shift() ?? true)) {
      throw new Error('no answer')
    }
  }
}))
vi.mock('./provider', () => ({
  provider: (
    _folder: string,
    n: { id: string },
    _prompt: string,
    receive: Start['receive'],
    resume: string | undefined,
    _role: string,
    _files: unknown,
    turns: Turns
  ) => {
    fake.starts.push({ id: n.id, resume, receive, turns })
    return {
      token: n.id,
      screen: `screen-${fake.starts.length}`,
      stop: () => undefined,
      ask: vi.fn()
    }
  }
}))
vi.mock('electron', () => ({
  app: { getVersion: () => '1.0.0' },
  dialog: {},
  ipcMain: { on: () => undefined }
}))
import { sessions } from './sessions'
import { restore } from './setup'
import { saveBoard } from './shared'
import { CONTINUE_LOST, LOST } from './ubuntu-link'
import { sessionHooks } from './session-hooks'
import { signal } from './program-events'
import type { Chat, View } from './shared'

const node = (id: string, parent: string | null, extra: Partial<Chat> = {}) =>
  ({
    id,
    parent,
    name: id,
    agent: 'claude',
    model: '',
    conversation: randomUUID(),
    state: 'Paused',
    line: '',
    start: 0,
    depth: parent ? 1 : 0,
    messages: [],
    interactive: true,
    kept: true,
    ...extra
  }) as Chat

async function hear(n: Chat, started: Start, sent = true) {
  const off = sessionHooks(n.id, n, started.turns)
  const receipts: ((ok: boolean) => void)[] = []
  try {
    const answer = await signal(
      n.id,
      JSON.stringify({ session_id: n.conversation, hook_event_name: 'UserPromptSubmit' }),
      (done) => receipts.push(done)
    )
    receipts.forEach((done) => done(sent))
    return outputOf(answer)?.additionalContext
  } finally {
    off?.()
  }
}
beforeEach(() => {
  vi.useFakeTimers()
  Object.assign(fake, { starts: [], answers: [false, false], tries: 0 })
})
afterEach(() => vi.useRealTimers())

it('opens every agent again with its own chat and tells each what of it was cut off', async () => {
  const nodes = [
    node('Director', null),
    node('Garden', 'Director'),
    node('Kitchen', 'Director'),
    node('Pond', 'Director')
  ]
  const chats = nodes.map((n) => n.conversation)
  const view = {
    board: { nodes, areas: [], run: 'r' },
    folder: '/home/demo/garden',
    wsl: true,
    available: ['claude'],
    roles: { director: '', manager: '' },
    quotas: {}
  } as unknown as View
  const host = sessions(view, () => undefined)
  nodes.forEach((n) => host.launch(n, '', true))
  Object.assign(nodes[0], { state: 'Idle', ready: true })
  Object.assign(nodes[1], { state: 'Working', ready: true })
  Object.assign(nodes[2], { state: 'Idle', ready: true })
  Object.assign(nodes[3], { state: 'Idle', ready: true })
  nodes.push(
    node('Water', 'Kitchen', {
      observed: 'x',
      helper: 'Process',
      state: 'Working',
      command: 'sh water.sh'
    })
  )
  const first = fake.starts.splice(0)
  expect(first).toHaveLength(4)
  first.forEach((s) => s.receive({ failure: 'The host went.', gone: 'silent' }))
  await vi.advanceTimersByTimeAsync(1600)
  expect(nodes.slice(0, 4).map((n) => [n.state, n.line])).toEqual(
    Array.from({ length: 4 }, () => ['Paused', LOST])
  )
  // Nothing about it stands in Chat, and nobody is opened while Ubuntu is away.
  expect(nodes.flatMap((n) => n.messages)).toEqual([])
  expect(fake.starts).toEqual([])
  // The person pauses one meanwhile: it stays so.
  nodes[3].held = true
  await vi.advanceTimersByTimeAsync(20000)
  expect(fake.tries).toBe(3)
  expect(fake.starts.map((s) => [s.id, s.resume])).toEqual([
    ['Director', chats[0]],
    ['Garden', chats[1]],
    ['Kitchen', chats[2]]
  ])
  expect(view.setupNotice).toBe('Ubuntu answers again. 3 agents continued.')
  expect(nodes[0].queued).toBeUndefined()
  expect(nodes[1].queued?.map((q) => q.text)).toEqual([CONTINUE_LOST])
  expect(nodes[2].queued).toBeUndefined()
  expect((await hear(nodes[0], fake.starts[0])) ?? '').not.toContain('water.sh')
  expect((await hear(nodes[1], fake.starts[1])) ?? '').not.toContain('water.sh')
  expect(await hear(nodes[2], fake.starts[2])).toContain('- Water: sh water.sh')
  expect(nodes[2].cutOff).toBeUndefined()
  expect((await hear(nodes[2], fake.starts[2])) ?? '').not.toContain('water.sh')
  expect(nodes.flatMap((n) => n.messages)).toEqual([])
  expect(nodes[3].state).toBe('Paused')
  // The late words of a host that is gone already change nothing.
  first[0].receive({ failure: 'again', gone: 'silent' })
  await vi.advanceTimersByTimeAsync(120000)
  expect(fake.starts).toHaveLength(3)
})

it('after a restart each agent still knows which of its commands the end cut off', async () => {
  const nodes = [
    node('Director', null, { state: 'Idle' }),
    node('Kitchen', 'Director', { state: 'Working' }),
    node('Water', 'Kitchen', {
      observed: 'x',
      helper: 'Process',
      state: 'Working',
      command: 'sh water.sh'
    })
  ]
  // What stood in the file when the app was ended: nobody had the time to write more.
  const board = JSON.parse(JSON.stringify(saveBoard({ nodes, areas: [], run: 'r' })))
  const view = {
    board,
    folder: '/home/demo/garden',
    wsl: true,
    roles: { director: '', manager: '' },
    quotas: {}
  } as unknown as View
  await restore(view)
  // Opened and closed once more without going on: still known, and not twice.
  await restore(view)
  const [director, kitchen, row] = view.board.nodes
  expect([director.cutOff, kitchen.cutOff, row.archived]).toEqual([
    undefined,
    [{ name: 'Water', command: 'sh water.sh' }],
    true
  ])
  // The person writes to it first: it reads of them as that turn begins, once, never in Chat.
  const host = sessions(view, () => undefined)
  host.say(kitchen, 'Good morning')
  expect(await hear(kitchen, fake.starts[0], false)).toContain('- Water: sh water.sh')
  expect(saveBoard(view.board).nodes[1].cutOff).toEqual([{ name: 'Water', command: 'sh water.sh' }])
  expect(await hear(kitchen, fake.starts[0])).toContain('- Water: sh water.sh')
  expect(kitchen.cutOff).toBeUndefined()
  expect((await hear(kitchen, fake.starts[0])) ?? '').not.toContain('water.sh')
  expect(kitchen.queued).toBeUndefined()
  expect(JSON.stringify(kitchen.messages)).not.toContain('water.sh')
})
