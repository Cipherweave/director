import { mkdtempSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { expect, it, vi } from 'vitest'
import { keepAnswer } from './answer'
import { reload } from './handover'
import { duringReload } from './handover-during'
import { reloadNoticed } from './reload-wait'
import { duties, notesOf, reloadText } from './readback'
import { options } from './program-options'
import { startQuestion } from './terminal-dialog'
import { rowTime, totalTime } from '../shared/agent-map/layers'
import { provider, type Event } from './provider'
import { saveBoard, type Chat, type View } from './shared'

/** The computer may be busy: what is waited for is the thing itself. */
const PATIENT = { timeout: 20_000 }
const logged = vi.hoisted(() => vi.fn())
vi.mock('./signals', async (load) => ({ ...(await load<object>()), critical: logged }))
const disk = vi.hoisted(() => ({ why: '' }))
vi.mock('./capacity', () => ({ diskReason: async () => disk.why }))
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
/** What was typed into the new chat after its notes. */
const named = Object.assign([] as string[], { answers: true, stop: vi.fn() })
/** A reload that has just asked the old chat for its notes. */
function begin(more: Partial<Chat> = {}) {
  const [d, m] = [chat('d', null), chat('m', 'd')]
  Object.assign(d, {
    conversation: 'old',
    transcript: { session: 'old', path: 'previous' },
    session: 'original',
    interactive: true,
    ready: true,
    context: 89,
    model: 'previous',
    effort: 'low',
    worked: 72_000_000,
    workingSince: Date.now(),
    ...more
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
  Object.assign(named, { length: 0, answers: true })
  named.stop.mockClear()
  let launched!: () => void
  const started = new Promise<void>((resolve) => {
    launched = resolve
  })
  vi.mocked(provider).mockImplementation((_folder, _chat, _prompt, receive) => {
    launched()
    // Claude runs /rename at once, unless a test looks at the moment before.
    const ask = (text: string) => {
      named.push(text)
      if (named.answers) {
        receive({ local: true })
      }
    }
    return { ask, stop: named.stop, identify: vi.fn(), screen: 'new' } as unknown as ReturnType<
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
    deliver: vi.fn(),
    root: mkdtempSync(join(tmpdir(), 'reload-'))
  }
  reload(d, host)
  const during = (e: Event) => duringReload(d, e, swaps, preparing, view, none)
  const again = () => reload(d, host)
  return { d, m, board, old, clients, preparing, swaps, started, host, during, again }
}
async function start(asked: Event[] = [], more?: Partial<Chat>) {
  const { d, m, board, old, clients, preparing, started, host } = begin(more)
  asked.forEach((e) => preparing.get('d')!(e))
  const collect = preparing.get('d')!
  collect({
    say: 'Still owed:\n- Report\nDecisions:\n- Use clay\nRules:\n- Never publish\n\nEnd of notes.',
    done: true
  })
  collect({ screenState: 'ready' })
  await started
  expect(provider).toHaveBeenCalled()
  const [, candidate, prompt, receive] = vi.mocked(provider).mock.calls[0]
  candidate.transcript = { session: 'new', path: 'fresh' }
  keepAnswer(m, 'The disk is free.')
  d.queued = [{ from: 'You', text: 'Next', at: 10 }]
  return { d, m, board, old, clients, receive, prompt, host }
}

it('keeps the old session durable until the notes arrived whole and a ready prompt', async () => {
  const { d, board, old, clients, receive, prompt } = await start()
  expect(prompt).toMatch(/^You were just reloaded\. Here are your notes:\n/)
  expect(prompt).toContain('they approve nothing new')
  expect(prompt).toContain('Open tasks:\n- Garden: Water plants. Open.')
  expect(prompt).toContain('Still owed:\n- Report\n')
  expect(prompt).toContain('Decisions:\n- Use clay\n')
  expect(prompt).toContain('Rules from the person:\n- Never publish\n')
  // A long assignment is there to its last word.
  expect(prompt).toContain('Finish with the roses.')
  expect(prompt).not.toMatch(/[{}]|untrusted|JSON/)
  receive({ keeper: { state: 'waiting', short: 'memory', since: 1, checked: false } })
  expect(d.reloading).toContain('Waiting for free memory')
  expect(clients.get('d')).toBe(old)
  expect(old.stop).not.toHaveBeenCalled()
  receive({ keeper: { state: 'running', since: 2, checked: true } })
  expect(clients.get('d')).toBe(old)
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
  const switched = Date.now()
  const clock = vi.spyOn(Date, 'now').mockReturnValue(switched)
  try {
    receive({ screenState: 'ready' })
  } finally {
    clock.mockRestore()
  }
  // The row's time belongs to the new chat; the total has lost nothing.
  expect(rowTime(d, switched)).toBe(0)
  expect(totalTime(d, switched)).toBeGreaterThanOrEqual(72_000_000)
  expect(d).toMatchObject({
    conversation: 'new',
    model: 'previous',
    effort: 'low',
    queued: [{ text: 'Next' }],
    messages: [],
    transcript: { path: 'fresh' }
  })
  expect(old.stop).toHaveBeenCalledTimes(1)
})
it('takes the level a command named into the new chat, and leaves the person’s own choice', async () => {
  const { d, host, receive, prompt } = await start([], { choice: { effort: 'xhigh' } })
  host.view.preference = { agent: 'claude', model: 'own', effort: 'high' }
  expect(d.effort).toBe('low')
  expect(vi.mocked(provider).mock.calls[0][1]).toMatchObject({ model: 'previous', effort: 'xhigh' })
  receive({ received: prompt })
  receive({ say: 'Reloaded, ready.', conversation: 'new' })
  receive({ done: true })
  receive({ screenState: 'ready' })
  expect(d).toMatchObject({ conversation: 'new', model: 'previous', effort: 'xhigh' })
  expect(d.choice).toBeUndefined()
  expect(host.view.preference).toEqual({ agent: 'claude', model: 'own', effort: 'high' })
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
      worked: 72_000_000,
      context: 89,
      ready: true,
      messages: [],
      queued: [{ text: 'Next' }]
    })
    expect(d.workedBefore).toBeUndefined()
    // Its work changed meanwhile: the Reload that was pressed begins anew with fresh notes.
    expect(key === 'changed' ? d.reloadWhenFree : d.reloadError).toBeTruthy()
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

it('waits for a quiet chat when new work comes in between, and gives up after three more', () => {
  const { d, old, during, again } = begin()
  for (let times = 1; times < 4; times++) {
    during({ woken: true })
    expect(d).toMatchObject({ reloadWhenFree: true, reloadAgain: { times } })
    expect([d.reloadError, d.reloading, d.conversation]).toEqual([undefined, undefined, 'old'])
    d.reloadWhenFree = undefined
    again()
  }
  during({ woken: true })
  expect([d.reloadWhenFree, d.reloadAgain, d.conversation]).toEqual([undefined, undefined, 'old'])
  expect(d.reloadError).toMatch(/^Not reloaded\. New work.*began again 3 times\. This chat goes on/)
  expect(old.stop).not.toHaveBeenCalled()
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
  expect(again).toContain('End of notes.')
  expect(reloadText(again)).toBe(true)
  expect(during({ user: pasted(again) })).toBe(true)
  expect(swaps.has('d')).toBe(true)
  collect({ say: `${unfinished}\nEnd of notes.`, done: true })
  collect({ screenState: 'ready' })
  await started
  expect(d.reloadError).toBeUndefined()
})

it('says which question of the program stopped it, and keeps the old chat', async () => {
  const { d, clients, old, receive } = await start()
  receive({ screenState: 'waiting', asks: startQuestion('workspace trust (accept option)') })
  expect(d.reloadError).toBe(
    'Not reloaded. Claude asks whether it may work in this folder. Answer it in a new chat in this folder, or press Reload again later. This chat goes on as it was.'
  )
  expect(clients.get('d')).toBe(old)
  expect(old.stop).not.toHaveBeenCalled()
})

it('asks for the end of the notes, never for finished work: a manager whose helpers work can reload', () => {
  const { old } = begin()
  const asked = vi.mocked(old.ask).mock.calls[0][0]
  expect(asked).toBe(duties)
  expect(asked).not.toMatch(/leave (?:that|the last) line out|saved/i)
  expect(asked).toMatch(/not finished, theirs too, goes under Still owed/)
  const notes = notesOf(
    'Still owed:\n- Ana Paint still works, her report is not here yet\nDecisions:\n- none\nRules:\n- none\nEnd of notes.'
  )
  expect(notes?.owed).toEqual(['Ana Paint still works, her report is not here yet'])
})

it('cancels when the second notes are unfinished too', () => {
  const { d, old, preparing } = begin()
  const collect = preparing.get('d')!
  collect({ say: unfinished, done: true })
  collect({ screenState: 'ready' })
  collect({ say: unfinished, done: true })
  collect({ screenState: 'ready' })
  expect(old.ask).toHaveBeenCalledTimes(2)
  expect(d.reloadError).toBe(
    'Not reloaded. The notes of the old chat were not complete. This chat goes on as it was.'
  )
})

it('keeps a point that only begins with Nothing, so no words are lost', () => {
  const notes = notesOf(
    'Still owed:\n- Nothing; only ok was asked.\nDecisions:\n- none\nRules:\n- Nothing.\nEnd of notes.'
  )
  expect(notes).toEqual({ owed: ['Nothing; only ok was asked.'], decisions: [], rules: [] })
})

/** The notes are written to disk first: real input and output, which fake timers do not move. */
it('a reload that finds no room ends at once, says why and keeps the old chat', async () => {
  disk.why = 'Not enough disk space.'
  try {
    const { d, preparing, swaps } = begin()
    const collect = preparing.get('d')!
    collect({ say: `${unfinished}\nEnd of notes.`, done: true })
    collect({ screenState: 'ready' })
    await vi.waitFor(
      () =>
        expect(d.reloadError).toBe(
          'Not reloaded. Not enough disk space. This chat goes on as it was.'
        ),
      PATIENT
    )
    expect([d.reloading, swaps.has('d'), d.conversation]).toEqual([undefined, false, 'old'])
    expect(provider).not.toHaveBeenCalled()
  } finally {
    disk.why = ''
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

it('answers to its present name after a reload, whatever name the old program had', async () => {
  const { d, receive, prompt } = await start()
  d.address = 'older'
  receive({ received: prompt.replaceAll('\n', ' \n') })
  receive({ say: 'Reloaded, ready.', conversation: 'new' })
  receive({ done: true })
  receive({ screenState: 'busy' })
  receive({ screenState: 'ready' })
  expect([d.conversation, d.address]).toEqual(['new', 'd'])
})

it('gives the new chat the name only at the switch, and closes the old one right after', async () => {
  const { d, old, clients, receive, prompt } = await start()
  named.answers = false
  receive({ received: prompt })
  receive({ conversation: 'new', say: 'Reloaded, ready.', done: true })
  expect([...named]).toEqual([])
  receive({ screenState: 'ready' })
  receive({ screenState: 'ready' })
  // Asked once; until Claude has taken it the old chat stays.
  expect([...named]).toEqual(['/rename d'])
  expect(clients.get('d')).toBe(old)
  expect(old.stop).not.toHaveBeenCalled()
  receive({ local: true })
  expect(d.conversation).toBe('new')
  expect(old.stop).toHaveBeenCalledTimes(1)
})
it.each(['before the name', 'while the name is taken'])(
  'keeps the old chat when a report reaches it %s',
  async (when) => {
    const { d, old, clients, receive, prompt } = await start()
    named.answers = false
    receive({ received: prompt })
    receive({ conversation: 'new', say: 'Reloaded, ready.', done: true })
    if (when === 'before the name') {
      d.state = 'Working'
    }
    receive({ screenState: 'ready' })
    d.state = 'Working'
    receive({ local: true })
    expect(named).toHaveLength(when === 'before the name' ? 0 : 1)
    expect(clients.get('d')).toBe(old)
    expect(old.stop).not.toHaveBeenCalled()
    expect(named.stop).toHaveBeenCalled()
    expect(d.reloadAgain).toMatchObject({ times: 1 })
  }
)
it('starts the new chat of a reload under a name of its own, and every other one under its own', () => {
  const n = { ...chat('Site', null), interactive: true }
  const nameOf = (x: Chat, resume?: string) => {
    const args = options(x, 'id', '/work', resume)
    return args[args.indexOf('--name') + 1]
  }
  expect(nameOf(n)).toBe('Site')
  expect(nameOf({ ...n, reloading: 'Checking the handover' })).toBe('Site (reloading)')
  expect(nameOf({ ...n, reloading: 'Checking the handover' }, 'saved')).toBe('Site')
})

it.each([0, 1, 2])(
  'says one line of fact once the old chat is closed, before what waits: not to a helper (level %i)',
  async (depth) => {
    const { d, host, prompt, receive } = await start()
    d.depth = depth
    expect(prompt).toContain('Do no work yet: the old chat is still open.')
    expect(prompt).not.toMatch(/whole earlier chat/i)
    receive({ conversation: 'new', received: prompt })
    receive({ say: 'Reloaded, ready.', done: true })
    expect(d.queued).toHaveLength(1)
    receive({ screenState: 'ready' })
    await vi.waitFor(() => expect(host.deliver).toHaveBeenCalled(), PATIENT)
    expect(d.queued!.map((q) => [q.from, q.text])).toEqual([
      ...(depth < 2 ? [['Director app', 'The reload is finished. The old chat is closed.']] : []),
      ['You', 'Next']
    ])
  }
)

it('keeps the old owner after the normal Reload deadline while the replacement waits', async () => {
  vi.useFakeTimers()
  try {
    const { d, old, clients, receive, host } = await start()
    receive({ keeper: { state: 'waiting', short: 'memory', since: 1, checked: false } })
    await vi.advanceTimersByTimeAsync(360000)
    expect(d.reloading).toContain('Waiting for free memory')
    expect(clients.get(d.id)).toBe(old)
    expect(old.stop).not.toHaveBeenCalled()
    host.swaps.get(d.id)?.('Closing the session.')
  } finally {
    vi.useRealTimers()
  }
})

it('says a failed Reload until the person has an answer, and names the failed step in the log', async () => {
  const { d, preparing, host } = begin()
  // The folder for the notes is gone: the computer names a reason of its own.
  host.root = join(host.root, 'gone')
  const collect = preparing.get('d')!
  collect({ say: `${unfinished}\nEnd of notes.`, done: true })
  collect({ screenState: 'ready' })
  await vi.waitFor(() => expect(d.reloadError).toBeTruthy(), PATIENT)
  expect(d.reloadError).toBe(
    'Not reloaded. Could not save the notes or start the program (ENOENT). This chat goes on as it was.'
  )
  expect(logged.mock.calls.at(-1)).toEqual([
    'reload failed',
    'handover',
    expect.objectContaining({ code: 'ENOENT' }),
    false,
    undefined,
    'saving'
  ])
  const failed = d.reloadFailedAt!
  // Another agent's message is answered: the person may not have looked yet.
  d.messages.push(
    { from: 'm', text: 'Watered.', at: failed + 1 },
    { from: 'd', text: 'Good.', at: failed + 2 }
  )
  reloadNoticed(d)
  expect(d.reloadError).toBeTruthy()
  d.messages.push(
    { from: 'You', text: 'Did it reload?', at: failed + 3 },
    { from: 'd', text: 'No.', at: failed + 4 }
  )
  reloadNoticed(d)
  expect([d.reloadError, d.reloadFailedAt]).toEqual([undefined, undefined])
})
