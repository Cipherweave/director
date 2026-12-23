import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type * as Disk from './start-disk'
import type { Computer } from '../shared/agent-map/resources'
import type { sessions } from './sessions'
import type { View } from './shared'

const gib = 1024 ** 3
const now = vi.hoisted(() => ({ c: undefined as unknown }))
vi.mock('../main/memory/map-computer', () => ({ computer: async () => now.c }))
vi.mock('./footprint', () => ({ footprint: () => undefined }))
vi.mock('./start-disk', async (original) => ({
  ...(await original<typeof Disk>()),
  startDisk: async () => ({ folder: '/demo', block: 4096, free: 1024 ** 4, total: 2 * 1024 ** 4 })
}))

/** The computer as it is at this moment, whatever its size. */
const pc = (more: Partial<Computer>): Computer => ({
  at: Date.now(),
  limits: [],
  agents: [],
  ...more
})
// Looking at a closed helper's copy reads its whole history.
const looks = vi.hoisted(() => ({ asked: [] as string[] }))
vi.mock('./worker-close', () => ({
  dropCopy: async (n: { id: string }) => {
    looks.asked.push(n.id)
  }
}))
const full = { total: 16 * gib, free: 0.2 * gib }
const empty = { total: 32 * gib, free: 16 * gib }

async function stand(mode: 'automatic' | 'tell' = 'automatic') {
  const { teamWatch, LOOK } = await import('./team-watch')
  const { makeChat } = await import('./workers')
  const { initial } = await import('./preferences')
  const top = makeChat('Director', 'claude', '')
  const boss = { ...makeChat('Web pages', 'claude', '', top), kept: true }
  const [old, young] = ['Old', 'New'].map((name, i) => ({
    ...makeChat(name, 'claude', '', boss),
    state: 'Working' as const,
    start: Date.now() + i
  }))
  const view = {
    folder: '/demo',
    available: ['claude'],
    settings: { ...initial, team: mode },
    board: { nodes: [top, boss, old, young], areas: [], run: 'r' }
  } as unknown as View
  const clients = new Map(view.board.nodes.map((n) => [n.id, {}]))
  const told: string[] = []
  const { observeStatusLimits } = await import('./usage')
  const host = {
    clients,
    active: (id: string) => clients.has(id),
    changing: () => false,
    close: (n: { id: string }) => clients.delete(n.id),
    team: {
      tell: (n: { name: string }, text: string) => told.push(`${n.name} ${text}`),
      hear: (n: { name: string }, text: string) => told.push(`${n.name} ${text}`)
    }
  } as unknown as ReturnType<typeof sessions>
  const watch = teamWatch(() => [{ view, host }])
  return {
    old,
    young,
    told,
    /** Percent of the week that is left, as the program's own status line tells it. */
    left: (n: number) =>
      observeStatusLimits({
        seven_day: { used_percentage: 100 - n, resets_at: Math.round(Date.now() / 1000) + 86400 }
      }),
    async run(seconds: number, read: () => Computer) {
      for (let i = 0; i < seconds; i++) {
        now.c = read()
        await watch(Date.now())
        await vi.advanceTimersByTimeAsync(1000)
      }
    },
    LOOK
  }
}

describe('the watch never stops an agent', () => {
  beforeEach(() => {
    vi.resetModules()
    vi.useFakeTimers()
  })
  afterEach(() => vi.useRealTimers())
  it('not with memory short, and not with a plan nearly used up', async () => {
    const w = await stand()
    w.left(1)
    await w.run(300, () => pc({ memory: full }))
    expect([w.old.state, w.young.state, w.told]).toEqual(['Working', 'Working', []])
  })
  it("looks at one closed helper's copy each half hour, never while others need the disk", async () => {
    const t = await stand()
    const { noteHeavy } = await import('../main/memory/heavy-steps')
    for (const n of [t.old, t.young]) {
      Object.assign(n, { archived: true, task: { copy: { folder: n.id } } })
    }
    const calm = () => pc({ memory: empty })
    await t.run(29 * 60, calm)
    expect(looks.asked).toEqual([])
    // A build or a test runs or waits.
    await t.run(180, () => (noteHeavy([{ pid: 5, project: '/x', waiting: true }]), calm()))
    expect(looks.asked).toEqual([])
    noteHeavy([])
    t.old.coming = 'opens'
    await t.run(60, calm)
    expect(looks.asked).toEqual([])
    t.old.coming = undefined
    await t.run(20 * 60, calm)
    expect(looks.asked).toHaveLength(1)
    await t.run(12 * 60, calm)
    expect([...looks.asked].sort()).toEqual([t.old.id, t.young.id].sort())
    // One that is gone is not asked about again.
    t.old.task!.copy!.joined = 1
    await t.run(60 * 60, calm)
    expect(looks.asked.slice(2)).toEqual([t.young.id, t.young.id])
  })
})
