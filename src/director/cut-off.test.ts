import { describe, expect, it, vi } from 'vitest'

vi.mock('./signals', () => ({ recorder: () => () => undefined, audit: () => undefined }))
import { noteCutOff, cutOffText, withCutOff } from './cut-off'
import { CONTINUE, resume } from './resume'
import { saveBoard, type Board, type Chat } from './shared'
import type { Hook } from './program-events'
import { separateCutOff } from './cut-off-migration'

const node = (id: string, parent: string | null, extra: Partial<Chat> = {}) =>
  ({
    id,
    parent,
    name: id,
    agent: 'claude',
    model: '',
    state: 'Idle',
    line: '',
    start: 0,
    depth: 0,
    messages: [],
    interactive: true,
    ...extra
  }) as Chat
const row = (id: string, parent: string, command = '', extra: Partial<Chat> = {}) =>
  node(id, parent, { observed: id, helper: 'Process', state: 'Working', command, ...extra })
const board = () => [
  node('Director', null),
  node('Garden', 'Director', { kept: true }),
  row('Water the beds', 'Garden', 'sh water.sh\n  --all'),
  row('Sub agent', 'Garden', '', { helper: 'Provider' }),
  row('Count seeds', 'Sub agent', 'python seeds.py'),
  row('Finished', 'Garden', 'true', { state: 'Done' }),
  row('Left', 'Garden', 'true', { archived: true }),
  row('Backup', 'Director', 'sh backup.sh')
]
const host = () => ({
  launch: (n: Chat) => void (n.state = 'Starting'),
  say: vi.fn()
})

describe('background commands that were cut off', () => {
  it('each agent hears of its own, also those under its sub agents, and only of open ones', () => {
    const nodes = board()
    noteCutOff(nodes, nodes[0])
    noteCutOff(nodes, nodes[1])
    expect(nodes[0].cutOff).toEqual([{ name: 'Backup', command: 'sh backup.sh' }])
    const text = cutOffText(nodes[1].cutOff ?? [])
    expect(text).toContain('- Water the beds: sh water.sh --all\n')
    expect(text).toContain('- Sub agent\n')
    expect(text).toContain('- Count seeds: python seeds.py\n')
    expect(text).not.toMatch(/Finished|Left|Backup/)
    expect(nodes[1].cutOff).toHaveLength(3)
  })
  it('is saved with the board until the agent was told', () => {
    const nodes = board()
    noteCutOff(nodes, nodes[1])
    const saved = JSON.parse(JSON.stringify(saveBoard({ nodes, areas: [], run: 'r' } as Board)))
    expect(saved.nodes[1].cutOff).toHaveLength(3)
  })
  it.each([true, false])('reopens an idle session silently, terminal=%s', (interactive) => {
    const nodes = board()
    const n = nodes[1]
    noteCutOff(nodes, n)
    Object.assign(n, { state: 'Paused', interactive })
    const h = host()
    resume(n, h)
    expect(n.queued).toBeUndefined()
    expect(h.say).not.toHaveBeenCalled()
    expect(n.cutOff).toHaveLength(3)
    expect(n.messages).toEqual([])
  })
  it('continues interrupted foreground work once without typing its background report', () => {
    const n = node('Garden', null, { state: 'Paused', cut: true, cutOff: [{ name: 'Seeds' }] })
    resume(n, host())
    expect(n.queued?.map((q) => q.text)).toEqual([CONTINUE])
    expect(n.cutOff).toEqual([{ name: 'Seeds' }])
  })
  it('keeps a report until socket delivery, retries failures and preserves newer reports', () => {
    const n = node('Garden', null, { cutOff: [{ name: 'Seeds' }] })
    const receipts: ((ok: boolean) => void)[] = []
    const hook: Hook = {
      hook_event_name: 'UserPromptSubmit',
      session_id: 'fixture',
      delivered: (f) => {
        receipts.push(f)
      }
    }
    const turns = withCutOff(n, { start: (_f?: Hook) => undefined })
    expect(turns.start()).toBeUndefined()
    expect(turns.start({ ...hook, agent_id: 'child' })).toBeUndefined()
    expect(turns.start(hook)).toContain('Seeds')
    expect(turns.start(hook)).toBeUndefined()
    receipts.shift()!(false)
    expect(turns.start(hook)).toContain('Seeds')
    n.cutOff = [...n.cutOff!, { name: 'Water' }]
    receipts.shift()!(true)
    expect(n.cutOff).toEqual([{ name: 'Water' }])
    expect(turns.start(hook)).toContain('Water')
    receipts.shift()!(true)
    expect(turns.start(hook)).toBeUndefined()
  })
  it('migrates only exact app envelopes, preserving Continue and unrelated messages', () => {
    const report = cutOffText([{ name: 'Seeds', command: 'seed.sh' }])!
    const n = node('Garden', null, {
      queued: [
        { from: 'Director app', text: `${CONTINUE}\n\n${report}`, at: 1 },
        { from: 'You', text: report, at: 2 },
        { from: 'Director app', text: `Ordinary words ${report}`, at: 3 }
      ],
      outgoing: { from: 'Director app', text: report }
    })
    separateCutOff(n, [n])
    expect(n.news).toEqual([report])
    expect(n.outgoing).toBeUndefined()
    expect(n.queued?.map((q) => q.text)).toEqual([CONTINUE, report, `Ordinary words ${report}`])
    const named = node('Director app', null)
    n.queued = [{ from: 'Director app', text: report, at: 4 }]
    separateCutOff(n, [n, named])
    expect(n.queued).toHaveLength(1)
  })
  it('stays short with many of them', () => {
    const n = node('Garden', null)
    noteCutOff(
      [n, ...Array.from({ length: 45 }, (_, i) => row(`r${i}`, 'Garden', 'x'.repeat(900)))],
      n
    )
    const text = cutOffText(n.cutOff ?? [])!
    expect(text).toContain('- and 25 more')
    expect(text.length).toBeLessThan(7000)
  })
})
