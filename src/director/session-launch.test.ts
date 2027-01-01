import { beforeEach, expect, it, vi } from 'vitest'
import { launcher } from './session-launch'
import type { Event } from './provider'
import type { Chat, View } from './shared'

const { provider } = vi.hoisted(() => ({
  provider: vi.fn((_folder: string, _node: Chat, _text: string, _receive: (e: Event) => void) => ({
    screen: 'screen'
  }))
}))
vi.mock('./provider', () => ({ provider }))
vi.mock('./commands', () => ({ verify: () => undefined }))
vi.mock('./start-queue', () => ({
  scheduleStart: (_node: Chat, entry: { start: () => void }) => entry.start()
}))

function setup(overrides: Partial<Chat>) {
  const node = {
    id: 'director',
    agent: 'claude',
    name: 'Director',
    model: '',
    depth: 0,
    messages: [],
    ...overrides
  } as Chat
  const view = { folder: '/demo', available: ['claude'] } as View
  const launch = launcher(
    view,
    new Map(),
    (_n, e: Event) => {
      if (e.screenState === 'ready') {
        node.ready = true
        node.line = 'Ready'
      }
    },
    vi.fn()
  )
  return { node, launch }
}

beforeEach(() => {
  provider.mockClear()
})

it('opens a missing chat empty and keeps its old messages available in Director', () => {
  const old = { from: 'You', text: 'The earlier chat', at: 1 }
  const { node, launch } = setup({
    interactive: true,
    conversation: 'invalid/id',
    session: 'old-session',
    messages: [old],
    worked: 5000
  })
  launch(node, '', true)
  expect(provider).toHaveBeenCalledWith(
    '/demo',
    node,
    '',
    expect.any(Function),
    undefined,
    [],
    expect.any(Function),
    undefined,
    false,
    false
  )
  expect(node.session).not.toBe('old-session')
  expect(node.messages).toEqual([
    old,
    expect.objectContaining({ note: true, text: 'The earlier chat was not found.' })
  ])
  expect(node.workedBefore).toBe(5000)
  expect(node.line).toBe('The earlier chat was not found.')
  provider.mock.calls[0][3]({ screenState: 'ready' })
  expect(node.line).toBe('The earlier chat was not found.')
})

it('reopens a saved chat on the model shown in the row', () => {
  const { node, launch } = setup({
    conversation: 'saved-chat',
    model: 'claude-opus-5-6',
    reported: { model: 'claude-opus-4-7' }
  })
  launch(node, '', true)
  expect(provider).toHaveBeenCalledWith(
    '/demo',
    expect.objectContaining({ model: 'claude-opus-4-7' }),
    '',
    expect.any(Function),
    'saved-chat',
    [],
    expect.any(Function),
    undefined,
    false,
    false
  )
})
