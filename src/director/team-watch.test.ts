import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type * as Disk from './start-disk'
import type { Computer } from '../shared/agent-map/resources'
import type { sessions } from './sessions'
import type { View } from './shared'

const gib = 1024 ** 3
const now = vi.hoisted(() => ({ c: undefined as unknown }))
vi.mock('../main/memory/map-computer', async (original) => ({
  ...(await original<object>()),
  computer: async () => now.c
}))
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
  it('leaves the saved information for an old helper’s work copy', async () => {
    const t = await stand()
    const copy = { folder: '/demo/old', branch: 'old', from: '/demo', at: 1 }
    t.old.archived = true
    t.old.task = { state: 'handed in', at: 1, copy: { ...copy } }
    await t.run(120, () => pc({ memory: empty }))
    expect(t.old.task.copy).toEqual(copy)
  })
})
