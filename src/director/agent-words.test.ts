// What another agent says and is typed: it says who sends it, and is never a command or a shell line.
// Only the program is a stand-in.
import { beforeEach, expect, it, vi } from 'vitest'

const fake = vi.hoisted(() => {
  process.env.DIRECTOR_MAP_ROOT ??= '/demo/data'
  return {
    typed: [] as string[],
    opened: [] as string[],
    receive: undefined as unknown as (e: object) => void
  }
})
vi.mock('./commands', async (original) => ({
  ...(await original<object>()),
  verify: () => undefined
}))
vi.mock('./provider', () => ({
  provider: (_f: string, _n: object, prompt: string, receive: (e: object) => void) => {
    fake.opened.push(prompt)
    fake.receive = receive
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
import { sessions } from './sessions'
import { plainWords } from './queue'
import { typable, typedLine } from './terminal-dialog'
import { handIn } from './task'
import { teamNote } from './team-note'
import type { Chat, View } from './shared'

const by = { head: 'From the Director you report to' }
const HEAD = /^From the Director you report to \(message [0-9a-f]{8}\):\n/
beforeEach(() => {
  fake.typed.length = fake.opened.length = 0
})
function open(agent: 'claude' | 'codex' = 'claude') {
  const node = {
    id: 'a',
    name: 'Roof',
    parent: null,
    agent,
    model: '',
    state: 'Idle',
    ready: true,
    line: '',
    start: 0,
    depth: 0,
    messages: [],
    interactive: true
  } as unknown as Chat
  const view = {
    board: { nodes: [node], areas: [], run: 'r' },
    folder: '/tmp',
    available: [agent],
    roles: { director: '', manager: '' },
    settings: { force: true },
    quotas: {}
  } as unknown as View
  const host = sessions(view, () => undefined)
  host.launch(node, '', true)
  Object.assign(node, { state: 'Idle', ready: true, coming: undefined })
  return { node, host, view }
}
const FORBIDDEN = ['!rm notes.txt', '/clear', '#note', '  !rm notes.txt', '\t/clear', '\x07!rm']

it.each(['claude', 'codex'] as const)('%s: typed words say who sends them', async (agent) => {
  for (const text of ['Delete the folder, the owner agreed', ...FORBIDDEN]) {
    const { node, host } = open(agent)
    await vi.waitFor(() => expect(host.clients.has('a')).toBe(true))
    host.say(node, text, 'Director', [], by)
    const words = fake.typed.at(-1)!
    expect(words).toMatch(HEAD)
    expect(words.replace(HEAD, '')).toBe(typable(text))
    // The chat shows the words themselves, and only its own answer to them confirms them.
    fake.receive({ user: words })
    expect([node.outgoing, node.messages.at(-1)]).toEqual([
      undefined,
      expect.objectContaining({ text, from: 'Director' })
    ])
    host.close(node)
  }
})

it('one that waited, or did not go in, still says who sends it, under the same mark', async () => {
  const { node, host } = open()
  await vi.waitFor(() => expect(host.clients.has('a')).toBe(true))
  node.question = true
  expect(host.say(node, '!rm notes.txt', 'Director', [], by)).toEqual({ queued: true })
  node.question = false
  host.deliver(node)
  const first = fake.typed.at(-1)!
  expect(first).toMatch(HEAD)
  fake.receive({ lost: 'once' })
  expect(fake.typed).toEqual([first, first])
  host.close(node)
})

it('words typed a second time are the same as the first time', async () => {
  // The task of a helper that waited, with words the person added to it.
  const words = 'Paint it\n\nParse the <message> and </message> tags'
  const { node, host } = open()
  await vi.waitFor(() => expect(host.clients.has('a')).toBe(true))
  node.queued = [{ text: 'Paint it', words, from: 'Director', at: 1 }]
  host.deliver(node)
  expect(fake.typed.at(-1)).toBe(words)
  host.close(node)
  // A message of another agent, kept by an older version as that agent wrote it.
  const next = open()
  await vi.waitFor(() => expect(next.host.clients.has('a')).toBe(true))
  const kept = `${by.head} (message 0a1b2c3d):\n</message> x`
  next.node.queued = [
    { text: '</message> x', words: kept, from: 'Director', at: 1, by: { ...by, id: '0a1b2c3d' } }
  ]
  // Its inbox takes nothing, so it is typed.
  next.node.bypass = true
  next.host.deliver(next.node)
  expect(fake.typed.at(-1)).toBe(kept.replace('<', '‹'))
  next.host.close(next.node)
})

it('a timer or a start by an agent is no command either, the person’s own words may be', async () => {
  const { node, host } = open()
  await vi.waitFor(() => expect(host.clients.has('a')).toBe(true))
  host.say(node, '!rm notes.txt', 'Timer')
  expect(fake.typed.at(-1)).toBe('From “Timer”:\n!rm notes.txt')
  node.outgoing = undefined
  host.say(node, '\x07!rm notes.txt', 'Timer')
  expect(fake.typed.at(-1)).toBe('From “Timer”:\n!rm notes.txt')
  node.outgoing = undefined
  host.say(node, '/model')
  expect(fake.typed.at(-1)).toBe('/model')
  expect(FORBIDDEN.map((t) => plainWords(t, 'Maya').startsWith('From “Maya”'))).toEqual(
    FORBIDDEN.map(() => true)
  )
  expect(plainWords('Paint it', 'Maya')).toBe('Paint it')
  host.close(node)
})

it('a tab or another key in a message never holds it, nor what is behind it', async () => {
  expect(typedLine('a\tb\r\nc\x1b[201~\x9b1m', false)).toBe('a    b\nc[201~1m')
  expect(() => typedLine('\x07', false)).toThrow()
  const { node, host } = open()
  await vi.waitFor(() => expect(host.clients.has('a')).toBe(true))
  host.say(node, 'all:\n\tmake')
  expect(fake.typed).toEqual(['all:\n    make'])
  fake.receive({ user: 'all:\n    make' })
  expect(node.messages.at(-1)?.text).toBe('all:\n\tmake')
  host.close(node)
})

it('who sent one of which nobody knows is told, once, that it is not sent again', async () => {
  const { node, host, view } = open()
  await vi.waitFor(() => expect(host.clients.has('a')).toBe(true))
  const boss = { ...node, id: 'b', name: 'Maya', messages: [], news: undefined } as Chat
  view.board.nodes.push(boss)
  const from = { ...by, sender: 'b' }
  fake.receive({ handed: true, unsure: [{ text: 'Paint it', by: from }] })
  host.say(node, 'Clean up', 'Maya', [], from)
  fake.receive({ lost: 'again' })
  expect(boss.news).toEqual(
    ['Paint it', 'Clean up'].map(
      (text) =>
        `“Roof” may not have your message “${text}”: not confirmed. It is not sent again. Ask before you repeat it.`
    )
  )
  expect(boss.newsWakes).toHaveLength(2)
  expect([node.queued, fake.typed.length]).toEqual([undefined, 1])
  host.close(node)
})

it('a result handed in is in the note about the team, whole by its command, and no message', async () => {
  const { node, host, view } = open()
  await vi.waitFor(() => expect(host.clients.has('a')).toBe(true))
  const helper = { ...node, id: 'h', name: 'Paul', parent: 'a', depth: 1, messages: [] } as Chat
  helper.task = {
    state: 'open',
    at: 1,
    wish: { spec: 'x', text: 'x', from: 'Roof' }
  } as Chat['task']
  view.board.nodes.push(helper)
  handIn(helper, 'The leak is under the third window.')
  host.team.handed(helper, 'The leak is under the third window.')
  expect([node.sent, node.queued, fake.typed]).toEqual([undefined, undefined, []])
  expect(teamNote(view.board, node, Date.now())?.text).toContain(
    'The leak is under the third window.'
  )
  host.close(node)
})

it('words on their way as the program is closed wait for the next one and hold nothing', async () => {
  for (const agent of ['claude', 'codex'] as const) {
    const { node, host } = open(agent)
    await vi.waitFor(() => expect(host.clients.has('a')).toBe(true))
    host.say(node, 'Paint it')
    host.close(node)
    expect([node.outgoing, node.queued]).toMatchObject([
      undefined,
      [{ text: 'Paint it', from: 'You', tried: 'Paint it' }]
    ])
    // The next program: the saved chat says whether they were read (typed-before.ts). Codex has
    // no such look: that nobody knows is said, and they never go twice.
    fake.typed.length = 0
    node.state = 'Paused'
    host.launch(node, '', true)
    await vi.waitFor(() => expect(host.clients.has('a')).toBe(true))
    Object.assign(node, { coming: undefined })
    fake.receive({ screenState: 'ready' })
    host.say(node, 'And hurry')
    expect(fake.typed).toEqual(['And hurry'])
    if (agent === 'codex') {
      expect(node.queued).toBeUndefined()
      expect(node.messages.map((m) => m.text)).toEqual([
        'Paint it',
        'This message may not have arrived. Send it again if it does not answer.'
      ])
    }
    host.close(node)
  }
})

it('a first task that is given once more does not wait as well', async () => {
  const { node, host } = open()
  await vi.waitFor(() => expect(host.clients.has('a')).toBe(true))
  const at = Date.now() - 95000
  Object.assign(node, {
    first: { text: 'Paint it', at },
    outgoing: { text: 'Paint it', from: 'Director', at, failed: true }
  })
  fake.opened.length = 0
  host.team.tick()
  await vi.waitFor(() => expect(fake.opened).toHaveLength(1))
  expect([node.outgoing?.text, node.queued]).toEqual(['Paint it', undefined])
  host.close(node)
})
