// After a start of the app nothing is typed into any terminal, whatever was stored. The person sends
// what is left, with its button. Only the program is a stand-in.
import { beforeEach, expect, it, vi } from 'vitest'

const fake = vi.hoisted(() => {
  process.env.DIRECTOR_MAP_ROOT ??= '/demo/data'
  return { typed: [] as string[], opened: [] as string[] }
})
vi.mock('./commands', async (original) => ({
  ...(await original<object>()),
  verify: () => undefined,
  preflight: async () => undefined
}))
vi.mock('./provider', () => ({
  provider: (_f: string, _n: object, prompt: string) => {
    fake.opened.push(prompt)
    return {
      token: 'token',
      screen: 'screen',
      watchStart: () => undefined,
      stop: () => undefined,
      ask: (text: string) => void fake.typed.push(text)
    }
  }
}))
vi.mock('electron', () => ({
  app: { getVersion: () => '1.0.0' },
  dialog: {},
  ipcMain: { on: () => undefined }
}))
import { expectAll } from './comeback'
import { rewrite } from './queue'
import { wake } from './resume'
import { controller } from './controller'
import { rest } from './setup'
import { saveBoard, type Chat, type View } from './shared'

beforeEach(() => {
  fake.typed.length = fake.opened.length = 0
})
const at = Date.now() - 60000
const went = { text: 'Paint it', from: 'You', at }
type Agent = Chat['agent']

/** The app is closed with these agents as they are, and opened again. */
async function reopened(agent: Agent, ...given: object[]) {
  const nodes = given.map((more, i) => ({
    id: `n${i}`,
    name: `Agent ${i}`,
    parent: i ? 'n0' : null,
    agent,
    model: '',
    state: 'Working',
    line: '',
    start: at,
    depth: i ? 1 : 0,
    messages: [],
    interactive: true,
    conversation: `chat-${i}`,
    ...more
  })) as unknown as Chat[]
  const saved = JSON.parse(JSON.stringify(saveBoard({ nodes, areas: [], run: 'r' })))
  const view = {
    board: saved,
    folder: '/tmp',
    available: [agent],
    roles: { director: '', manager: '' },
    settings: { force: true, terminals: true },
    quotas: {}
  } as unknown as View
  rest(view)
  view.available = [agent]
  expectAll(view)
  const no = () => undefined
  const { host, act } = controller(view, {} as never, no, no, undefined!, async () => undefined)
  const back = view.board.nodes.filter((n) => n.coming === 'waits')
  wake(back, host, () => undefined)
  await vi.waitFor(() => expect(fake.opened.length).toBe(back.length), 10_000)
  // Each stands at its prompt, and is asked for its next words as often as events come.
  for (const n of back) {
    Object.assign(n, { state: 'Idle', ready: true, coming: undefined })
    host.deliver(n)
    host.deliver(n)
  }
  return { view, host, act, nodes: view.board.nodes, back }
}

for (const agent of ['claude', 'codex'] as const) {
  it(`${agent}: a message on its way, one that waited and one never read type nothing`, async () => {
    const { host, nodes } = await reopened(
      agent,
      { outgoing: { ...went, words: 'Paint it' } },
      { queued: [went, { ...went, text: 'And hurry', at: at + 1 }] },
      { unread: [{ ...went, prompt: 'Paint it' }], state: 'Idle' }
    )
    expect([fake.opened, fake.typed]).toEqual([['', '', ''], []])
    expect(nodes.map((n) => n.queued?.map((q) => [q.text, q.stays]))).toEqual([
      [['Paint it', 'unsure']],
      [
        ['Paint it', 'unsent'],
        ['And hurry', 'unsent']
      ],
      undefined
    ])
    // What is written now goes in at once and takes none of them along.
    host.say(nodes[1], 'New words')
    expect(fake.typed).toEqual(['New words'])
    Object.assign(nodes[1], { outgoing: undefined, state: 'Idle', ready: true })
    // Its button: once, and only this one.
    expect(rewrite(nodes[1], at + 1, 'And hurry')).toBe(true)
    host.deliver(nodes[1])
    host.deliver(nodes[1])
    expect(fake.typed).toEqual(['New words', 'And hurry'])
    expect(nodes[1].queued).toMatchObject([{ text: 'Paint it', stays: 'unsent' }])
    nodes.forEach((n) => host.close(n))
  })
}

it('an order that never went in starts nobody; the person continues that one', async () => {
  const order = { text: 'Build the shed', returning: false, files: [] }
  const task = {
    state: 'open',
    wish: { spec: 'Dig', text: 'Dig', from: 'Director' },
    waits: { for: 'room', since: at }
  }
  const { host, act, nodes, back } = await reopened(
    'codex',
    {},
    { deferred: order, state: 'Starting', conversation: undefined },
    { task, state: 'Starting', conversation: undefined }
  )
  expect([back.map((n) => n.id), fake.opened, fake.typed]).toEqual([['n0'], [''], []])
  expect(nodes.slice(1).map((n) => [n.state, n.held, n.line])).toEqual(
    [1, 2].map(() => ['Paused', true, 'Not started before the app closed'])
  )
  // Neither does Continue on the one above.
  await act({ action: 'continue', id: nodes[0].id })
  expect(fake.opened).toEqual([''])
  await act({ action: 'continue', id: nodes[1].id })
  await vi.waitFor(() => expect(fake.opened).toEqual(['', 'Build the shed']), 10_000)
  await act({ action: 'continue', id: nodes[2].id })
  await vi.waitFor(() => expect(fake.opened).toEqual(['', 'Build the shed', 'Dig']), 10_000)
  nodes.forEach((n) => host.close(n))
})

it('a Director whose first words never went in waits as well', async () => {
  const deferred = { text: 'Build the shed', returning: false, files: [] }
  const { nodes } = await reopened('codex', { deferred, conversation: undefined })
  expect([fake.opened, fake.typed, nodes[0].state]).toEqual([[], [], 'Paused'])
})

it('Send and Continue on a parent leave its paused child closed', async () => {
  const { host, act, nodes } = await reopened('claude', {}, {})
  const [parent, child] = nodes
  host.close(child)
  child.state = 'Paused'

  await act({ action: 'send', id: parent.id, text: 'Hello' })
  expect(fake.typed).toEqual(['Hello'])
  expect(fake.opened).toEqual(['', ''])
  expect(child.state).toBe('Paused')

  host.close(parent)
  parent.state = 'Paused'
  await act({ action: 'continue', id: parent.id })
  expect(fake.opened).toEqual(['', '', ''])
  expect(child.state).toBe('Paused')
  host.close(parent)
})
