// Under 350 MB the app may close a helper for a moment. Real session code; programs are stand-ins.
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { fake, node, reopened, by, prompt } from './comeback-fixture'
import type { KeeperLine, KeeperList } from '../shared/agent-map/keeper'
import { memoryStop } from './memory-stop'
import { sessions } from './sessions'
import type { Chat } from './shared'

const MB = 2 ** 20
const written = vi.fn()

beforeEach(() => {
  vi.useRealTimers()
  written.mockClear()
  Object.assign(fake, { starts: [], asked: [], have: ['claude', 'codex'] })
})

const team = () => [
  node('Director', null),
  node('Garden', 'Director'),
  node('Pond', 'Garden', { name: 'Pond work' }),
  node('Tree', 'Garden')
]
async function trial(nodes: Chat[]) {
  const view = reopened([])
  view.board.nodes = nodes
  view.available = ['claude', 'codex']
  const host = sessions(view, () => undefined)
  for (const n of nodes.filter((x) => !x.observed)) {
    host.launch(n, '', true)
  }
  await vi.waitFor(() => expect(fake.starts).toHaveLength(nodes.filter((x) => !x.observed).length))
  nodes.filter((x) => !x.observed).forEach((n) => prompt(n.id))
  host.steppedBy((n) => memory.step(n))
  let at = 1000
  let list: KeeperList | undefined
  const memory = memoryStop(
    () => [{ view, host }],
    () => undefined,
    () => list,
    written
  )
  /** A reading of the small program: how much is free, and what runs. */
  const look = (free: number, rows: KeeperLine[] = [], limit = 'memory') => {
    at += 1000
    list = { at, free: { [limit]: free * MB }, total: { [limit]: 8000 * MB }, rows }
    memory.look()
  }
  const pass = (ms: number) => void (at += ms)
  const starts = (id: string) => fake.starts.filter((s) => s.id === id)
  const short = () => (look(300), look(300))
  return {
    view,
    host,
    memory,
    look,
    pass,
    short,
    starts,
    words: () => written.mock.calls.flat().join('\n')
  }
}
/** As a real chat says it: while it works, its prompt is not free. */
const work = (n: Chat) =>
  fake.starts.findLast((s) => s.id === n.id)!.receive({ screenState: 'busy' })

describe('when memory is nearly used up', () => {
  it('never closes the Director or a manager', async () => {
    const t = await trial([node('Director', null), node('Garden', 'Director')])
    for (let i = 0; i < 20; i++) t.look(50)
    expect(fake.starts).toHaveLength(2)
    expect(fake.starts.every((s) => !vi.mocked(s.stop).mock.calls.length)).toBe(true)
  })

  it('leaves a helper that leads helpers of its own', async () => {
    const t = await trial([...team().slice(0, 3), node('Fish', 'Pond')])
    work(by(t.view, 'Fish'))
    t.short()
    expect(t.starts('Pond')).toHaveLength(1)
  })

  it('closes one that rests before one that works, and only one', async () => {
    const t = await trial(team())
    work(by(t.view, 'Pond'))
    t.short()
    await vi.waitFor(() => expect(t.starts('Tree')).toHaveLength(2))
    t.look(300)
    expect(t.starts('Pond')).toHaveLength(1)
    expect(t.starts('Tree')[0].stop).toHaveBeenCalled()
  })

  it('needs two readings, and none that is over again', async () => {
    const t = await trial(team())
    t.look(300)
    t.memory.look()
    t.look(900)
    t.look(300)
    expect(fake.starts).toHaveLength(4)
  })

  it('opens it again with its session, and it waits for room', async () => {
    const t = await trial(team())
    work(by(t.view, 'Tree'))
    t.short()
    await vi.waitFor(() => expect(t.starts('Pond')).toHaveLength(2))
    const pond = by(t.view, 'Pond')
    const again = t.starts('Pond')[1]
    expect([again.resume, again.continueTurn]).toEqual(['chat-pond', false])
    again.receive({ keeper: { state: 'waiting', short: 'memory', checked: true } })
    expect([pond.state, pond.archived, pond.held]).toEqual(['Starting', undefined, undefined])
    again.receive({ keeper: { state: 'running', checked: true } })
    prompt('Pond')
    expect([pond.state, pond.messages[0].text]).toEqual(['Idle', 'Hello'])
  })

  it('tells its manager once, with the reason', async () => {
    const t = await trial(team())
    work(by(t.view, 'Tree'))
    t.short()
    await vi.waitFor(() => expect(fake.asked).toHaveLength(1))
    expect(fake.asked[0]).toMatch(/^Garden: From Director, the app, not from a person: .*300 MB/)
    expect(fake.asked[0]).toContain('"Pond work"')
    t.look(300)
    expect(fake.asked).toHaveLength(1)
  })

  it('closes one at work only between two steps, and it goes on by itself', async () => {
    const t = await trial(team())
    by(t.view, 'Pond').agent = 'codex'
    work(by(t.view, 'Pond'))
    work(by(t.view, 'Tree'))
    t.short()
    await new Promise((r) => setTimeout(r, 700))
    // It may be in the middle of a sentence.
    expect(fake.starts).toHaveLength(4)
    const tree = t.starts('Tree')[0]
    tree.receive({ tool: 'Edit a file', toolId: 'a' })
    t.look(300)
    tree.receive({ finished: 'a' })
    await vi.waitFor(() => expect(t.starts('Tree')).toHaveLength(2), { timeout: 3000 })
    expect(t.starts('Tree')[1]).toMatchObject({ resume: 'chat-tree', continueTurn: true })
    expect(t.starts('Pond')).toHaveLength(1)
  })

  it('finds the moment between two steps of one that is always at a command', async () => {
    const t = await trial(team().slice(0, 3))
    const pond = by(t.view, 'Pond')
    work(pond)
    const { receive } = t.starts('Pond')[0]
    const command = { observed: 'c', helper: 'Process', state: 'Working', interactive: false }
    receive({ tool: 'Sleep', note: 'Sleep', command: 'sleep 2', toolId: 'a' })
    t.view.board.nodes.push(node('sleep 2', 'Pond', command as Partial<Chat>))
    // Every look falls into the command: nobody is chosen, but one is waited for.
    t.short()
    t.look(300)
    expect([t.starts('Pond').length, written.mock.calls.length]).toEqual([1, 0])
    receive({ finished: 'a' })
    // The row of the command goes a moment after its step.
    await new Promise((r) => setTimeout(r, 900))
    expect(t.starts('Pond')).toHaveLength(1)
    by(t.view, 'sleep 2').state = 'Done'
    await vi.waitFor(() => expect(t.starts('Pond')).toHaveLength(2), { timeout: 1500 })
    expect(t.starts('Pond')[1]).toMatchObject({ resume: 'chat-pond', continueTurn: true })
  })

  it('does not close one that began its next step meanwhile', async () => {
    const t = await trial(team().slice(0, 3))
    work(by(t.view, 'Pond'))
    const { receive } = t.starts('Pond')[0]
    receive({ tool: 'Edit', note: 'Edit', command: 'x', toolId: 'a' })
    t.short()
    receive({ finished: 'a' })
    receive({ tool: 'Edit', note: 'Edit', command: 'y', toolId: 'b' })
    await new Promise((r) => setTimeout(r, 3200))
    expect(t.starts('Pond')).toHaveLength(1)
  })

  it.each([
    ['a message on its way', { outgoing: { text: 'x', from: 'You', files: [], at: 1 } }],
    ['a message that waits', { queued: [{ text: 'x', from: 'You', at: 1 }] }],
    ['words the person types', { writing: true }],
    ['a question', { question: true }],
    ['a pause', { held: true }],
    ['no chat to come back to', { conversation: undefined }]
  ] as [string, Partial<Chat>][])('leaves one with %s, and says so', async (_what, extra) => {
    const t = await trial(team().slice(0, 3))
    Object.assign(by(t.view, 'Pond'), extra)
    for (let i = 0; i < 5; i++) t.look(300)
    expect(t.starts('Pond')).toHaveLength(1)
    expect(t.words()).toMatch(/300 MB free.*nothing was stopped/)
    expect(written).toHaveBeenCalledTimes(1)
  })

  it('leaves one whose own command still runs', async () => {
    const command = { observed: 'c', helper: 'Process', state: 'Working', interactive: false }
    const t = await trial([
      ...team().slice(0, 3),
      node('sleep 900', 'Pond', command as Partial<Chat>)
    ])
    t.short()
    expect([t.starts('Pond').length, written.mock.calls.length]).toEqual([1, 1])
  })

  it('leaves a helper that keeps a section of the checklist', async () => {
    const t = await trial(team().slice(0, 3))
    t.view.board.areas.push({ id: 'a', name: 'Pond work', manager: 'Pond' } as never)
    t.short()
    expect(t.starts('Pond')).toHaveLength(1)
  })

  it('leaves one that has handed in its work to the regular end', async () => {
    const t = await trial(team().slice(0, 3))
    const over = { task: { state: 'handed in', at: 1 }, completedTurn: true, end: 1 }
    Object.assign(by(t.view, 'Pond'), over)
    t.short()
    expect(t.starts('Pond')).toHaveLength(1)
  })

  it('counts a chat with programs beside it, such as tool servers, as one at rest', async () => {
    const t = await trial(team().slice(0, 3))
    by(t.view, 'Pond').tasks = 3
    t.short()
    await vi.waitFor(() => expect(t.starts('Pond')).toHaveLength(2))
  })

  it('takes two different limits, or two readings far apart, for no shortage', async () => {
    const t = await trial(team())
    t.look(300)
    t.look(300, [], 'windows memory')
    t.look(300)
    t.pass(20000)
    t.look(300)
    await new Promise((r) => setTimeout(r, 50))
    expect(fake.starts).toHaveLength(4)
  })

  it('tells the manager the truth when it cannot be opened again', async () => {
    const t = await trial(team().slice(0, 3))
    t.view.available = []
    t.short()
    await vi.waitFor(() => expect(fake.asked).toHaveLength(1))
    expect(fake.asked[0]).toContain('could not be opened again')
  })

  it('says after ten seconds that nobody came between two steps', async () => {
    const t = await trial(team().slice(0, 3))
    work(by(t.view, 'Pond'))
    for (let i = 0; i < 5; i++) t.look(300)
    expect(written).not.toHaveBeenCalled()
    for (let i = 0; i < 10; i++) t.look(300)
    expect(written).toHaveBeenCalledTimes(1)
  })

  it('says it again only after memory was free in between', async () => {
    const t = await trial(team().slice(0, 2))
    t.short()
    t.look(300)
    t.look(900)
    t.short()
    expect(written).toHaveBeenCalledTimes(2)
  })

  it('lets a build go first, and waits for one that ends', async () => {
    const t = await trial(team())
    const row = (extra: Partial<KeeperLine>): KeeperLine =>
      ({
        id: 'b',
        kind: 'build',
        side: 'ubuntu',
        state: 'running',
        checked: true,
        alive: true,
        ...extra
      }) as KeeperLine
    for (let i = 0; i < 4; i++) t.look(300, [row({})])
    for (let i = 0; i < 4; i++) t.look(300, [row({ kind: 'agent', state: 'stopping' })])
    expect(fake.starts).toHaveLength(4)
    t.look(300, [row({ state: 'waiting' })])
    t.look(300, [row({ state: 'waiting' })])
    await vi.waitFor(() => expect(fake.starts).toHaveLength(5))
  })
})
