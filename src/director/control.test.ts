import { describe, expect, it, vi } from 'vitest'
vi.mock('./capacity', () => ({ checkDisk: async () => undefined }))
const diagnostic = vi.hoisted(() => vi.fn())
vi.mock('./signals', async (original) => {
  const { criticalLog } = await import('./critical-log')
  return { ...(await original<object>()), critical: criticalLog(diagnostic) }
})
import { workers } from './workers'
import { flags, help } from './commands'
import { initial } from './preferences'
import { teamList, truth } from './team'
import { rest } from './setup'
import { shortModel } from '../shared/agent-map/layers'
import type { Chat, View } from './shared'

function setup(extra: Partial<Chat> = {}, stops = true) {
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
    roles: { director: '', manager: '' },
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
    (n) => {
      did.push(`close ${n.name}`)
      clients.delete(n.id)
    },
    () => false,
    (n, force) => {
      did.push(`reload ${n.name}${force ? ' and stop its work' : ''}`)
      return { waiting: false }
    }
  )
  const run = async (n: Chat, op: string, line: string) =>
    team.route(n, op, flags((line.match(/"[^"]*"|\S+/g) ?? []).map((x) => x.replaceAll('"', ''))))
  return { d, m, w, other, view, did, run, tick: team.tick, label: team.control.label }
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
    did.length = 0
    await run(d, 'manager-resume', '--name "Price check"')
    expect(did).toEqual(['launch Price check true'])
    // It rests until somebody writes to it.
    expect(m.queued ?? []).toEqual([])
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
    // Director carries no messages: it names the programs' own way instead.
    for (const op of ['worker-message', 'manager-message']) {
      await expect(run(d, op, '--name "Helper one" --spec "Go on"')).rejects.toThrow(/SendMessage/)
    }
    expect([did, w.queued, w.messages.length]).toEqual([[], undefined, 1])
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
  it('answers a start with the model it runs', async () => {
    const { d, run } = setup()
    expect(
      await run(d, 'worker-start', '--task-title X --spec Y --model claude-haiku-5-5')
    ).toMatchObject({ name: 'X', model: 'Haiku 5.5' })
  })
  it('lists every command in help', () => {
    const text = help.examples.join('\n')
    for (const op of ['start', 'pause', 'resume', 'reload', 'stop', 'rename', 'remove']) {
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
  expect([m.queued, m.unread]).toEqual([undefined, undefined])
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
  await run(d, 'manager-reload', '--name Prices --force yes')
  expect(did.at(-1)).toBe('reload Prices and stop its work')
  await run(d, 'manager-reload', '--name Prices')
  expect(did.at(-1)).toBe('reload Prices')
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

it('a manager can resume a saved assignment from the old start queue', async () => {
  const { view, m, w, did, run } = setup()
  const task = {
    state: 'open',
    wish: { spec: 'Dig', text: 'Dig', from: 'Prices' },
    waits: { for: 'room', since: 1 }
  }
  Object.assign(w, { state: 'Starting', conversation: undefined, task })
  rest(view)
  expect([w.state, w.held, w.deferred?.text]).toEqual(['Paused', true, 'Dig'])
  await run(m, 'worker-resume', '--name "Helper one"')
  expect([did, w.state, w.held]).toEqual([['launch Helper one true'], 'Starting', undefined])
})

it('a start whose program never took its task is failed, and Resume starts it with that task', async () => {
  const { m, w, view, did, run, tick } = setup()
  diagnostic.mockClear()
  tick()
  expect(diagnostic).not.toHaveBeenCalled()
  const first = { text: 'Guide\n\nDig', at: Date.now() - 181000 }
  Object.assign(w, { state: 'Starting', line: 'Waiting for the prompt', first })
  tick()
  tick()
  expect(diagnostic).toHaveBeenCalledExactlyOnceWith(
    expect.stringMatching(/critical: task unconfirmed \| workers \| count 1\n$/),
    false
  )
  expect([w.state, w.line, truth(view.board, w)]).toEqual([
    'Failed',
    'Did not take its task',
    'task not confirmed'
  ])
  const answer = await run(m, 'worker-resume', '--name "Helper one"')
  expect(answer).toMatchObject({ resumed: true })
  expect(did).toEqual(['close Helper one', 'launch Helper one Guide\n\nDigundefined'])
  expect([w.state, w.first?.told, truth(view.board, w)]).toEqual(['Starting', undefined, 'working'])
})

it('an Optimize scan does not hold a finished helper open', async () => {
  const { view, w, did, tick } = setup()
  Object.assign(w, {
    state: 'Idle',
    completedTurn: true,
    end: Date.now(),
    task: { state: 'handed in' }
  })
  view.plan = { id: 'scan', eligible: [], step: 'Reading', ready: false, readings: [] }
  tick()
  await vi.waitFor(() => expect(did).toContain('close Helper one'))
})

it('nobody gets a name that another agent has: it is the address for the others', async () => {
  const { m, other, view, run } = setup()
  view.settings = { ...initial }
  for (const name of ['notes', 'Helper one', 'Prices']) {
    await expect(run(m, 'worker-start', `--task-title "${name}" --spec Dig`)).rejects.toThrow(
      'Another agent has that name'
    )
    await expect(run(other, 'worker-start', `--task-title "${name}" --spec Dig`)).rejects.toThrow(
      'Another agent has that name'
    )
  }
  expect(view.board.nodes).toHaveLength(4)
})
it('after a new name it is told that the old one stays the address until it opens again', async () => {
  const { d, m, run } = setup()
  expect(await run(d, 'manager-rename', '--name Prices --to "Price check"')).toEqual({
    renamed: 'Price check'
  })
  m.address = 'Prices'
  expect(await run(d, 'manager-rename', '--name "Price check" --to Costs')).toEqual({
    renamed: 'Costs',
    note: 'SendMessage reaches it as "Prices" until it is opened again.'
  })
  // Meanwhile nobody else gets the old name, nor the same one with another space in it.
  await expect(run(d, 'manager-start', '--name prices --spec Dig')).rejects.toThrow('has that name')
  await expect(run(d, 'manager-rename', '--name Notes --to Prices')).rejects.toThrow(
    'has that name'
  )
  await expect(run(d, 'manager-start', '--name "Helper  one" --spec Dig')).rejects.toThrow(
    'has that name'
  )
})

// Seen on 1 January 2027: "--effort xhigh" at a reload was taken without an error and did nothing.
it('reloads with another model or level, and refuses what does not exist', async () => {
  const { d, m, did, run } = setup()
  m.reported = { model: 'claude-opus-5-6', effort: 'high' }
  expect(await run(d, 'manager-reload', '--name Prices --effort xhigh')).toEqual({
    waiting: false,
    with: { effort: 'xhigh' }
  })
  expect(did).toEqual(['reload Prices'])
  expect(m.choice).toEqual({ effort: 'xhigh' })
  m.choice = undefined
  for (const [line, why] of [
    ['--effort huge', 'Choose low, medium, high, xhigh, max'],
    ['--model gpt-6.2-sol', 'start a new agent'],
    ['--model claude-nonsense', 'valid Claude model'],
    ['--exact yes', '--exact goes with --model'],
    ['--efort xhigh', 'manager-reload does not know --efort, so nothing was done'],
    ['--to Costs', 'does not know --to']
  ]) {
    await expect(run(d, 'manager-reload', `--name Prices ${line}`)).rejects.toThrow(why)
  }
  await expect(run(d, 'manager-pause', '--name Prices --effort low')).rejects.toThrow(
    'does not know --effort'
  )
  await expect(
    run(d, 'manager-start', '--name New --spec Dig --effort huge --model claude-opus-5-6')
  ).rejects.toThrow('"huge" is no --effort of this model')
  expect(did).toEqual(['reload Prices'])
  expect(m.choice).toBeUndefined()
})
it('opens a paused agent with another level, and does not change one that is open', async () => {
  const { d, m, did, run } = setup()
  await expect(run(d, 'manager-resume', '--name Prices --effort max')).rejects.toThrow(
    'Use manager-reload'
  )
  expect(m.effort).toBeUndefined()
  await run(d, 'manager-pause', '--name Prices')
  m.reported = { model: 'claude-opus-5-6', effort: 'high' }
  await run(d, 'manager-resume', '--name Prices --effort max')
  // The launch goes on with the model it last ran with: a level alone does not change that.
  expect(m.reported?.model).toBe('claude-opus-5-6')
  expect(m.effort).toBe('max')
  await run(d, 'manager-pause', '--name Prices')
  await run(d, 'manager-resume', '--name Prices --model claude-sonnet-5-6 --effort max')
  expect(m).toMatchObject({ model: 'claude-sonnet-5-6', effort: 'max', reported: undefined })
  expect(did.at(-1)).toBe('launch Prices true')
})
it('shows what each agent really runs with', () => {
  const { d, m, view } = setup({ effort: 'low', model: 'claude-opus-5-6' })
  const row = () => teamList(view.board, d).find((n) => n.name === 'Prices')
  expect(row()).toMatchObject({ model: shortModel('claude-opus-5-6'), effort: 'low' })
  m.reported = { model: 'claude-sonnet-5-6', effort: 'xhigh' }
  expect(row()).toMatchObject({ model: shortModel('claude-sonnet-5-6'), effort: 'xhigh' })
})
