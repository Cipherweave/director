import { mkdtempSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { expect, it, vi } from 'vitest'
import type { Hook } from './program-events'
import { keepAnswer } from './answer'
import { reload } from './handover'
import { duringReload } from './handover-during'
import { duties, notesOf, reloadText } from './readback'
import { provider, type Event } from './provider'
import { saveBoard, type Chat, type View } from './shared'

const room = vi.hoisted(() => ({ why: '' }))
vi.mock('./capacity', () => ({ queuedReason: async () => room.why }))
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
/** A reload that has just asked the old chat for its notes. */
function begin() {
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
  m.brief = `Look after the garden. ${'Every bed and every pot counts. '.repeat(12)}Finish with the roses.`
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
  const swaps = new Map<string, (reason?: string) => void>()
  const host = {
    swaps,
    preparing,
    verify: none,
    clients,
    view,
    update: none,
    receive: none,
    release: none,
    deliver: none,
    root: mkdtempSync(join(tmpdir(), 'reload-'))
  }
  reload(d, host)
  const during = (e: Event) => duringReload(d, e, swaps, preparing, view, none)
  return { d, m, board, old, clients, preparing, swaps, started, host, during }
}
async function start(asked: Event[] = []) {
  const { d, m, board, old, clients, preparing, started } = begin()
  asked.forEach((e) => preparing.get('d')!(e))
  const collect = preparing.get('d')!
  collect({
    say: 'Still owed:\n- Report\nDecisions:\n- Use clay\nRules:\n- Never publish\n\nAll saved.',
    done: true
  })
  collect({ screenState: 'ready' })
  await started
  expect(provider).toHaveBeenCalled()
  const [, candidate, prompt, receive, , , , turns] = vi.mocked(provider).mock.calls[0]
  candidate.transcript = { session: 'new', path: 'fresh' }
  keepAnswer(m, 'The disk is free.')
  d.queued = [{ from: 'You', text: 'Next', at: 10 }]
  return { d, m, board, old, clients, receive, turns, prompt }
}

it('keeps the old session durable until the notes arrived whole and a ready prompt, leaving team news unread', async () => {
  const { d, board, old, clients, receive, turns, prompt } = await start()
  expect(prompt).toMatch(/^You were just reloaded\. Here are your notes:\n/)
  expect(prompt).toContain('they approve nothing new')
  expect(prompt).toContain('Open tasks:\n- Garden: Water plants. Open.')
  expect(prompt).toContain('Still owed:\n- Report\n')
  expect(prompt).toContain('Decisions:\n- Use clay\n')
  expect(prompt).toContain('Rules from the person:\n- Never publish\n')
  // A long assignment is there to its last word.
  expect(prompt).toContain('Finish with the roses.')
  expect(prompt).not.toMatch(/[{}]|untrusted|JSON/)
  const hook = {
    session_id: 'new',
    hook_event_name: 'UserPromptSubmit',
    delivered: vi.fn()
  } as Hook
  expect(turns?.start(hook)).toBeUndefined()
  expect(turns?.step(hook)).toBeUndefined()
  turns?.end?.()
  receive({ received: prompt.replaceAll('\n', ' \n') })
  receive({ say: 'Reloaded, ready.', conversation: 'new' })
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
  receive({ screenState: 'busy' })
  expect(d.conversation).toBe('old')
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
it.each(['other reply', 'cut in the middle', 'cut at the end', 'unseen', 'failure', 'changed'])(
  'rolls back on %s, even if a late valid answer arrives',
  async (key) => {
    const { d, board, old, clients, receive, prompt } = await start()
    if (key === 'changed') {
      board.areas[0].checks[0].text = 'Plant seeds'
    }
    if (key !== 'unseen') {
      receive({
        received:
          key === 'cut in the middle'
            ? prompt.replace('- Use clay\n', '')
            : key === 'cut at the end'
              ? prompt.slice(0, -60)
              : prompt
      })
    }
    receive({
      conversation: 'new',
      say: key === 'other reply' ? 'Hello, what shall we do?' : 'Reloaded, ready.'
    })
    receive(key === 'failure' ? { failure: 'failed' } : { done: true })
    receive({ screenState: 'ready' })
    receive({ received: prompt })
    receive({ conversation: 'new', say: 'Reloaded, ready.', done: true })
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

/** As Claude's hook hands a typed block of text on. */
const pasted = (text: string) =>
  `\n\n<pasted_content id="9ac3">\n${text}\n</pasted_content id="9ac3">\n`

it('knows its own request and note inside the wrapper Claude puts around typed text', async () => {
  const wrapped = begin()
  expect(wrapped.during({ user: pasted(duties) })).toBe(true)
  expect(wrapped.swaps.has('d')).toBe(true)
  expect(wrapped.d.reloadWhenFree).toBeUndefined()
  expect(reloadText(pasted(duties))).toBe(true)

  const { d, receive, prompt } = await start([{ user: pasted(duties) }])
  receive({ received: pasted(prompt) })
  receive({ say: 'Reloaded, ready.', conversation: 'new' })
  receive({ done: true })
  receive({ screenState: 'ready' })
  expect(d.reloadError).toBeUndefined()
  expect(d.conversation).toBe('new')
})

it('stops with a clear message instead of starting a cancelled reload for ever', () => {
  const { d, host, during } = begin()
  for (const round of [1, 2]) {
    during({ woken: true })
    expect([round, d.reloadWhenFree, d.reloadError]).toEqual([round, true, undefined])
    d.reloadWhenFree = undefined
    reload(d, host)
  }
  during({ woken: true })
  expect(d.reloadWhenFree).toBeUndefined()
  expect(d.reloadError).toMatch(/^Reload cancelled\. New work kept starting/)
})

const unfinished = 'Still owed:\n- Report\nDecisions:\n- none\nRules:\n- none'

it('asks once more for complete notes when the last line is missing', async () => {
  const { d, old, preparing, swaps, started, during } = begin()
  const collect = preparing.get('d')!
  collect({ say: unfinished, done: true })
  expect(old.ask).toHaveBeenCalledTimes(1)
  collect({ screenState: 'ready' })
  expect(old.ask).toHaveBeenCalledTimes(2)
  const again = vi.mocked(old.ask).mock.calls[1][0]
  expect(again).toContain('All saved.')
  expect(reloadText(again)).toBe(true)
  expect(during({ user: pasted(again) })).toBe(true)
  expect(swaps.has('d')).toBe(true)
  collect({ say: `${unfinished}\nAll saved.`, done: true })
  collect({ screenState: 'ready' })
  await started
  expect(d.reloadError).toBeUndefined()
})

it('cancels when the second notes are unfinished too', () => {
  const { d, old, preparing } = begin()
  const collect = preparing.get('d')!
  collect({ say: unfinished, done: true })
  collect({ screenState: 'ready' })
  collect({ say: unfinished, done: true })
  collect({ screenState: 'ready' })
  expect(old.ask).toHaveBeenCalledTimes(2)
  expect(d.reloadError).toBe('Reload cancelled. The old chat did not confirm its work was saved.')
})

it('keeps a point that only begins with Nothing, so no words are lost', () => {
  const notes = notesOf(
    'Still owed:\n- Nothing; only ok was asked.\nDecisions:\n- none\nRules:\n- Nothing.\nAll saved.'
  )
  expect(notes).toEqual({ owed: ['Nothing; only ok was asked.'], decisions: [], rules: [] })
})

/** The notes are written to disk first: real input and output, which fake timers do not move. */
async function queuedUp(d: Chat) {
  while (!d.reloading?.startsWith('Queued')) {
    await new Promise(setImmediate)
  }
}

it('does not count the wait for memory as the new chat failing to answer', async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  room.why = 'Not enough free memory.'
  try {
    const { d, preparing, swaps } = begin()
    const collect = preparing.get('d')!
    collect({ say: `${unfinished}\nAll saved.`, done: true })
    collect({ screenState: 'ready' })
    await queuedUp(d)
    await vi.advanceTimersByTimeAsync(400000)
    expect(d.reloadError).toBeUndefined()
    expect(d.reloading).toBe('Queued. Not enough free memory.')
    expect(provider).not.toHaveBeenCalled()
    room.why = ''
    await vi.advanceTimersByTimeAsync(5000)
    expect(provider).toHaveBeenCalledTimes(1)
    swaps.get('d')!('Closing the session.')
  } finally {
    room.why = ''
    vi.useRealTimers()
  }
})

it('gives up the wait for memory after a while and says why', async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  room.why = 'Not enough free memory.'
  try {
    const { d, preparing } = begin()
    const collect = preparing.get('d')!
    collect({ say: `${unfinished}\nAll saved.`, done: true })
    collect({ screenState: 'ready' })
    await queuedUp(d)
    await vi.advanceTimersByTimeAsync(900000)
    expect(d.reloadError).toBe(
      'Reload cancelled. The new chat could not start. Not enough free memory.'
    )
  } finally {
    room.why = ''
    vi.useRealTimers()
  }
})

it('still swaps when the team only got busier or wrote progress meanwhile', async () => {
  const { d, m, board, receive, prompt } = await start()
  m.state = 'Working'
  Object.assign(board.areas[0].checks[0], { state: 'doing', progress: 'Reading', waits: 'A: b' })
  receive({ received: prompt })
  receive({ say: 'Reloaded, ready.', conversation: 'new' })
  receive({ done: true })
  receive({ screenState: 'ready' })
  expect(d.reloadError).toBeUndefined()
  expect(d.conversation).toBe('new')
})
