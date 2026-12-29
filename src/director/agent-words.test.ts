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
import { typedLine } from './terminal-dialog'
import type { Chat, View } from './shared'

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
  return { node, host }
}
const FORBIDDEN = ['!rm notes.txt', '/clear', '#note', '  !rm notes.txt', '\t/clear', '\x07!rm']

it('words typed a second time are the same as the first time', async () => {
  // The task of a helper that waited, with words the person added to it.
  const words = 'Paint it\n\nParse the <message> and </message> tags'
  const { node, host } = open()
  await vi.waitFor(() => expect(host.clients.has('a')).toBe(true), 10_000)
  node.queued = [{ text: 'Paint it', words, from: 'Director', at: 1 }]
  host.deliver(node)
  expect(fake.typed.at(-1)).toBe(words)
  host.close(node)
})

it('the task from another agent is no command, the person’s own words may be', async () => {
  const { node, host } = open()
  await vi.waitFor(() => expect(host.clients.has('a')).toBe(true), 10_000)
  host.say(node, '!rm notes.txt', 'Maya')
  expect(fake.typed.at(-1)).toBe('From “Maya”:\n!rm notes.txt')
  node.outgoing = undefined
  host.say(node, '\x07!rm notes.txt', 'Maya')
  expect(fake.typed.at(-1)).toBe('From “Maya”:\n!rm notes.txt')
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
  await vi.waitFor(() => expect(host.clients.has('a')).toBe(true), 10_000)
  host.say(node, 'all:\n\tmake')
  expect(fake.typed).toEqual(['all:\n    make'])
  fake.receive({ user: 'all:\n    make' })
  expect(node.messages.at(-1)?.text).toBe('all:\n\tmake')
  host.close(node)
})

it('words on their way as the program is closed are typed by the person only', async () => {
  for (const agent of ['claude', 'codex'] as const) {
    const { node, host } = open(agent)
    await vi.waitFor(() => expect(host.clients.has('a')).toBe(true), 10_000)
    host.say(node, 'Paint it')
    host.close(node)
    expect([node.outgoing, node.queued]).toMatchObject([
      undefined,
      [{ text: 'Paint it', from: 'You', stays: 'unsure' }]
    ])
    fake.typed.length = 0
    node.state = 'Paused'
    host.launch(node, '', true)
    await vi.waitFor(() => expect(host.clients.has('a')).toBe(true), 10_000)
    Object.assign(node, { state: 'Idle', ready: true, coming: undefined })
    host.deliver(node)
    // It holds up nothing that is written now.
    host.say(node, 'And hurry')
    expect(fake.typed).toEqual(['And hurry'])
    expect(node.queued).toMatchObject([{ text: 'Paint it', stays: 'unsure' }])
    host.close(node)
  }
})
