import { mkdtempSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { expect, it, vi } from 'vitest'
import type { Hook } from './program-events'
import { keepAnswer } from './answer'
import { reload } from './handover'
import { provider, type Event } from './provider'
import { saveBoard, type Chat, type View } from './shared'

vi.mock('./capacity', () => ({ queuedReason: async () => '' }))
vi.mock('./provider', () => ({
  provider: vi.fn(() => ({ stop: vi.fn(), identify: vi.fn(), screen: 'new' }))
}))

const chat = (id: string, parent: string | null) =>
  ({
    id,
    name: id,
    parent,
    depth: parent ? 1 : 0,
    agent: 'claude',
    model: '',
    state: 'Idle',
    line: '',
    start: 1,
    messages: []
  }) as Chat
async function start() {
  const [d, m] = [chat('d', null), chat('m', 'd')]
  Object.assign(d, {
    conversation: 'old',
    transcript: { session: 'old', path: 'previous' },
    session: 'original',
    interactive: true,
    ready: true,
    context: 89,
    model: 'previous',
    effort: 'low'
  })
  const board = {
    nodes: [d, m],
    areas: [
      {
        id: 'a',
        name: 'Garden',
        checks: [{ id: 'c', text: 'Water plants', state: 'open' as const, revision: 1 }]
      }
    ],
    run: 'r'
  }
  const view = { board, folder: '/', roles: { director: '', manager: '' } } as unknown as View
  const old = { ask: vi.fn(), stop: vi.fn() } as unknown as ReturnType<typeof provider>
  const preparing = new Map<string, (e: Event) => void>()
  const clients = new Map([[d.id, old]])
  const none = vi.fn()
  vi.mocked(provider).mockClear()
  let launched!: () => void
  const started = new Promise<void>((resolve) => {
    launched = resolve
  })
  vi.mocked(provider).mockImplementation(() => {
    launched()
    return { stop: vi.fn(), identify: vi.fn(), screen: 'new' } as unknown as ReturnType<
      typeof provider
    >
  })
  reload(d, {
    swaps: new Map(),
    preparing,
    verify: none,
    clients,
    view,
    update: none,
    receive: none,
    release: none,
    deliver: none,
    root: mkdtempSync(join(tmpdir(), 'reload-'))
  })
  const collect = preparing.get('d')!
  collect({
    say: '{"saved":true,"owed":["Report"],"decisions":["Use clay"],"rules":["Never publish"]}',
    done: true
  })
  collect({ screenState: 'ready' })
  await started
  expect(provider).toHaveBeenCalled()
  const [, candidate, prompt, receive, , , , turns] = vi.mocked(provider).mock.calls[0]
  candidate.transcript = { session: 'new', path: 'fresh' }
  const data = JSON.parse(prompt.split('Record ')[1])
  keepAnswer(m, 'The disk is free.')
  d.queued = [{ from: 'You', text: 'Next', at: 10 }]
  return { d, m, board, old, clients, receive, turns, data }
}

it('keeps the old session durable until a complete readback and a ready prompt, leaving team news unread', async () => {
  const { d, board, old, clients, receive, turns, data } = await start()
  expect(data).toMatchObject({
    owed: ['Report'],
    tasks: [['Garden', 'Water plants', 'open', '', '']],
    helpers: [['m', 'd', 'Idle', '']],
    decisions: ['Use clay'],
    rules: ['Never publish']
  })
  const hook = {
    session_id: 'new',
    hook_event_name: 'UserPromptSubmit',
    delivered: vi.fn()
  } as Hook
  expect(turns?.start(hook)).toBeUndefined()
  expect(turns?.step(hook)).toBeUndefined()
  turns?.end?.()
  receive({ say: JSON.stringify(data), conversation: 'new' })
  receive({ done: true })
  expect(saveBoard(board).nodes[0]).toMatchObject({
    conversation: 'old',
    session: 'original',
    context: 89,
    queued: [{ text: 'Next' }],
    reloading: undefined,
    transcript: { session: 'old', path: 'previous' }
  })
  expect(clients.get('d')).toBe(old)
  receive({ screenState: 'ready' })
  expect(d).toMatchObject({
    conversation: 'new',
    model: 'previous',
    effort: 'low',
    queued: [{ text: 'Next' }],
    messages: [],
    transcript: { path: 'fresh' }
  })
  expect(turns?.start(hook)).toContain('The disk is free.')
  expect(old.stop).toHaveBeenCalledTimes(1)
})
it.each(['receipt', 'tasks', 'helpers', 'decisions', 'rules', 'owed', 'failure', 'changed'])(
  'rolls back on %s, even if a late valid answer arrives',
  async (key) => {
    const { d, board, old, clients, receive, data } = await start()
    if (key === 'changed') {
      board.areas[0].checks[0].text = 'Plant seeds'
    }
    receive({
      conversation: 'new',
      say:
        key === 'receipt'
          ? data.confirmation
          : JSON.stringify(['changed', 'failure'].includes(key) ? data : { ...data, [key]: [] })
    })
    receive(key === 'failure' ? { failure: 'failed' } : { done: true })
    receive({ screenState: 'ready' })
    receive({ conversation: 'new', say: JSON.stringify(data), done: true })
    receive({ screenState: 'ready' })
    expect(d).toMatchObject({
      conversation: 'old',
      session: 'original',
      context: 89,
      ready: true,
      messages: [],
      queued: [{ text: 'Next' }]
    })
    expect(d.reloadError).toBeTruthy()
    expect(clients.get('d')).toBe(old)
    expect(old.stop).not.toHaveBeenCalled()
  }
)
