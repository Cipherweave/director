import { describe, expect, it, vi } from 'vitest'
vi.mock('./capacity', () => ({ checkStart: async () => ({ memory: 1 }), releaseSlot: () => {} }))
import { workers } from './workers'
import { flags, help } from './commands'
import { initial } from './preferences'
import type { Chat, View } from './shared'

function setup(extra: Partial<Chat> = {}, stops = true, saved = () => Promise.resolve()) {
  const node = (id: string, parent: string | null, depth: number, more: Partial<Chat> = {}) =>
    ({
      id,
      parent,
      name: id,
      agent: 'claude',
      model: '',
      state: 'Idle',
      line: '',
      start: 0,
      depth,
      messages: [{ from: id, text: 'hi', at: 1 }],
      interactive: true,
      ready: true,
      conversation: 'c',
      ...more
    }) as Chat
  const d = node('Director', null, 0)
  const m = node('Prices', 'Director', 1, { kept: true, ...extra })
  const w = node('Helper one', 'Prices', 2)
  const other = node('Notes', 'Director', 1, { kept: true })
  const view = {
    available: ['claude'],
    folder: '/x',
    settings: {},
    board: {
      run: 'r',
      nodes: [d, m, w, other],
      areas: [
        {
          id: 'a',
          name: 'Prices',
          manager: 'Prices',
          checks: [{ id: '1', text: 'x', state: 'open', revision: 0 }]
        }
      ]
    }
  } as unknown as View
  const did: string[] = []
  const clients = new Map(
    [d, m, w, other].map((n) => [n.id, { token: n.id, finish: async () => stops, stop: () => {} }])
  )
  const team = workers(
    view,
    () => {},
    clients as never,
    (n, text, again) => {
      did.push(`launch ${n.name} ${text}${again}`)
      n.state = 'Starting'
      clients.set(n.id, { token: n.id, finish: async () => stops, stop: () => {} })
    },
    (n, text, from) => {
      did.push(`say ${n.name} ${text} ${from}`)
      return { queued: n.state === 'Working' }
    },
    (n) => {
      did.push(`close ${n.name}`)
      clients.delete(n.id)
    },
    () => false,
    (n) => {
      did.push(`reload ${n.name}`)
      return { waiting: false }
    },
    {
      ask: (n, text) => did.push(`ask ${n.name} ${text}`),
      tell: (n, text) => did.push(`tell ${n.name} ${text}`),
      tick: () => {}
    },
    saved
  )
  const run = async (n: Chat, op: string, line: string) =>
    team.route(n, op, flags((line.match(/"[^"]*"|\S+/g) ?? []).map((x) => x.replaceAll('"', ''))))
  return { d, m, w, other, view, did, run, label: team.control.label }
}

const states: Partial<Chat>[] = [
  { state: 'Idle' },
  { state: 'Working' },
  { state: 'Waiting for you', question: true },
  { state: 'Waiting', ready: false, outgoing: { text: '/model', from: 'You' } },
  { state: 'Connection lost', ready: false },
  { state: 'Starting', ready: false },
  { state: 'Failed' },
  { state: 'Paused', ready: false },
  { state: 'Paused', ready: false, held: true }
]
const busy = (s: Partial<Chat>) => s.state === 'Working' || !!s.outgoing
describe('the Director controls every agent, in every state', () => {
  it.each([
    ['claude', 'claude'],
    ['claude', 'codex'],
    ['codex', 'claude'],
    ['codex', 'codex']
  ] as const)(
    'keeps task ownership with saved %s manager and %s helper choices',
    async (manager, helper) => {
      const { d, view, run } = setup()
      const model = { claude: 'claude-haiku-5-5', codex: 'gpt-6-luna' }
      view.available = ['claude', 'codex']
      view.settings = {
        ...initial,
        manager: { agent: manager, model: model[manager] },
        helper: { agent: helper, model: model[helper] }
      }
      await run(d, 'manager-start', '--name Events --spec Picnic')
      const boss = view.board.nodes.at(-1)!
      expect([boss.parent, boss.agent, boss.model]).toEqual([d.id, manager, model[manager]])
      const area = view.board.areas.find((a) => a.manager === boss.id)!
      area.checks.push({ id: 'invite', text: 'Invitation', state: 'open', revision: 0 })
      await run(boss, 'worker-start', '--task-title Invitation --spec Draft --item Invitation')
      const child = view.board.nodes.at(-1)!
      expect([child.parent, child.agent, child.model]).toEqual([boss.id, helper, model[helper]])
      expect(area.checks[0].assignee).toBe(child.id)
    }
  )
  it.each(states)('%j', async (state) => {
    for (const force of ['', ' --force yes']) {
      for (const op of ['manager-remove', 'manager-stop']) {
        const { d, m, view, run } = setup(state)
        const act = run(d, op, `--name prices${force}`)
        if (busy(state) && !force) {
          await expect(act).rejects.toThrow(/--force yes/)
          expect(m.archived).toBeFalsy()
          continue
        }
        await act
        expect(op === 'manager-remove' ? m.archived : m.state).toBe(
          op === 'manager-remove' ? true : 'Paused'
        )
        // The checklist always stays.
        expect(view.board.areas[0].checks).toHaveLength(1)
      }
    }
    const { d, m, did, view, run } = setup(state)
    await run(d, 'manager-rename', '--name Prices --to "Price check"')
    expect([m.name, view.board.areas[0].name, m.messages[0].from]).toEqual(
      Array(3).fill('Price check')
    )
    await run(d, 'manager-pause', '--name "Price check"')
    expect([m.state, m.held]).toEqual(['Paused', true])
    await expect(run(d, 'manager-message', '--name "Price check" --spec Go')).rejects.toThrow(
      /manager-resume/
    )
    did.length = 0
    await run(d, 'manager-resume', '--name "Price check"')
    expect(did).toEqual(['launch Price check true'])
    expect(m.queued?.length ?? 0).toBe(state.state === 'Working' ? 1 : 0)
    const again = setup(state)
    await again.run(again.d, 'manager-reload', '--name Prices --force yes')
    expect(again.did.at(-1)).toMatch(/^(?:reload|launch) Prices/)
  })
  it('removes a program that does not answer, with force, and frees its name at once', async () => {
    const { d, m, view, run } = setup({ state: 'Connection lost', ready: false }, false)
    await expect(run(d, 'manager-remove', '--name Prices')).rejects.toThrow()
    expect(m.archived).toBeFalsy()
    await run(d, 'manager-remove', '--name Prices --force yes')
    expect(m.archived).toBe(true)
    await run(d, 'manager-start', '--name Prices --spec "Go on"')
    const fresh = view.board.nodes.at(-1)!
    expect([fresh.name, view.board.areas.length, view.board.areas[0].manager]).toEqual([
      'Prices',
      1,
      fresh.id
    ])
  })
  it('reaches helpers of managers, and a manager only its own', async () => {
    const { d, m, w, other, did, run } = setup()
    await run(d, 'worker-message', '--name "Helper one" --spec "Go on"')
    expect(did).toEqual(['say Helper one Go on Director'])
    await expect(run(other, 'worker-stop', '--name "Helper one"')).rejects.toThrow(/not under you/)
    await expect(run(m, 'manager-remove', '--name Notes')).rejects.toThrow(/not under you/)
    await expect(run(w, 'manager-remove', '--name Notes')).rejects.toThrow(/Only the Director/)
    await expect(run(d, 'manager-remove', '--name Director')).rejects.toThrow(/itself/)
    await run(m, 'worker-stop', '--name "Helper one"')
    expect(w.retired).toBe(true)
  })
  it('moves a running helper under another manager and touches nothing else', async () => {
    const { d, m, w, other, view, did, run } = setup()
    w.state = 'Working'
    const chat = w.messages
    expect(await run(d, 'worker-move', '--name "Helper one" --under notes')).toEqual({
      moved: 'Helper one',
      under: 'Notes'
    })
    expect([w.parent, w.depth, w.state, w.messages === chat, did]).toEqual([
      other.id,
      2,
      'Working',
      true,
      []
    ])
    // One that stood beside the managers takes its helpers and its section along.
    const own = { ...w, id: 'own', name: 'Loose', parent: d.id, depth: 1 } as Chat
    const sub = { ...w, id: 'sub', name: 'Sub', parent: 'own', depth: 2 } as Chat
    view.board.nodes.push(own, sub)
    view.board.areas.push({ id: 'b', name: 'Loose', manager: 'own', checks: [] })
    await run(d, 'worker-move', '--name Loose --under Prices')
    expect([own.parent, own.depth, sub.depth, view.board.areas[1].manager]).toEqual([
      m.id,
      2,
      3,
      m.id
    ])
    await expect(run(d, 'manager-move', '--name Notes --under Prices')).rejects.toThrow(
      /stays under/
    )
    await expect(run(d, 'worker-move', '--name Loose --under Nobody')).rejects.toThrow(
      /Managers: Prices, Notes/
    )
    await expect(run(m, 'worker-move', '--name Loose --under Notes')).rejects.toThrow(
      /Only the Director/
    )
  })
  it('starts a helper under the manager of its subject', async () => {
    const { d, m, view, run } = setup()
    await run(d, 'worker-start', '--task-title X --spec Y --under prices')
    expect([view.board.nodes.at(-1)!.parent, view.board.nodes.at(-1)!.depth]).toEqual([m.id, 2])
    await expect(run(m, 'worker-start', '--task-title Z --spec Y --under Notes')).rejects.toThrow(
      /Leave --under out/
    )
  })
  it('says that a message is sent once it is on the disk, or that it is not there yet', async () => {
    vi.useFakeTimers()
    let done = () => {}
    const { d, run } = setup({}, true, () => new Promise((r) => (done = r)))
    const answers: unknown[] = []
    const send = () =>
      void run(d, 'manager-message', '--name Prices --spec Go').then((a) => answers.push(a))
    send()
    await vi.advanceTimersByTimeAsync(4000)
    expect(answers).toEqual([])
    done()
    await vi.advanceTimersByTimeAsync(1)
    expect(answers).toEqual([{ agent: 'Prices', sent: true }])
    send()
    await vi.advanceTimersByTimeAsync(5100)
    expect(answers[1]).toMatchObject({ sent: true, note: expect.stringContaining('not save') })
    vi.useRealTimers()
  })
  it('answers a start with the model it runs', async () => {
    const { d, run } = setup()
    expect(
      await run(d, 'worker-start', '--task-title X --spec Y --model claude-haiku-5-5')
    ).toMatchObject({ name: 'X', model: 'Haiku 5.5' })
  })
  it('lists every command in help', () => {
    const text = help.examples.join('\n')
    for (const op of [
      'start',
      'message',
      'pause',
      'resume',
      'reload',
      'stop',
      'rename',
      'remove',
      'attach'
    ]) {
      expect(text).toContain(`manager-${op} --name`)
    }
    expect(text).toContain('--area "Review" --manager')
  })
})

it('stop drops everything that waits, also what Claude took and has not read', async () => {
  const { d, m, run } = setup({ state: 'Working' })
  const q = { text: 'Paint it', from: 'You', at: 1 }
  Object.assign(m, { queued: [q], unread: [{ ...q, prompt: q.text }] })
  await run(d, 'manager-stop', '--name Prices --force yes')
  expect([m.queued, m.unread, m.sent]).toEqual(Array(3).fill(undefined))
})

it('a name the person gives is only for the map: agents keep the name and id they know', async () => {
  const { d, m, w, other, view, did, run, label } = setup()
  label(w, '  Photos ')
  label(m, 'Shop')
  expect([w.id, w.name, w.label, m.name, m.label]).toEqual([
    'Helper one',
    'Helper one',
    'Photos',
    'Prices',
    'Shop'
  ])
  expect([view.board.areas[0].name, m.messages[0].from]).toEqual(['Prices', 'Prices'])
  await run(d, 'manager-message', '--name Prices --spec Go')
  expect(did.join()).toContain('Prices Go')
  // Nobody is called like another one, whichever of its two names that is.
  expect(() => label(m, 'photos')).toThrow('Another agent has that name.')
  expect(() => label(m, 'helper ONE')).toThrow('Another agent has that name.')
  expect(() => label(m, 'x'.repeat(81))).toThrow('Enter a name.')
  expect(m.label).toBe('Shop')
  // An agent cannot see that name, so it is never in its way.
  await run(d, 'manager-rename', '--name Notes --to Shop')
  expect(other.name).toBe('Shop')
  label(m, '')
  label(w, 'Helper one')
  expect(['label' in m, 'label' in w]).toEqual([false, false])
})
