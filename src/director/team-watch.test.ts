import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type * as Disk from './start-disk'
import type { Computer } from '../shared/agent-map/resources'
import type { Hook } from './program-events'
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
const looks = vi.hoisted(() => ({ asked: 0, open: 0, most: 0 }))
vi.mock('./worker-close', () => ({
  dropCopy: async () => {
    looks.asked++
    looks.most = Math.max(looks.most, ++looks.open)
    await new Promise((done) => setTimeout(done, 100))
    looks.open--
  }
}))
const full = { total: 16 * gib, free: 1.5 * gib }
const empty = { total: 24 * gib, free: 12 * gib }

async function stand(mode: 'automatic' | 'tell' = 'automatic') {
  const { teamWatch, LOOK } = await import('./team-watch')
  const { makeChat } = await import('./workers')
  const { hooksOf } = await import('./hooks')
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
  const heard: string[] = []
  const { observeStatusLimits } = await import('./usage')
  const host = {
    clients,
    active: (id: string) => clients.has(id),
    changing: () => false,
    close: (n: { id: string }) => clients.delete(n.id),
    team: {
      tell: (n: { name: string }, text: string) => told.push(`${n.name} ${text}`),
      hear: (n: { name: string }, text: string) => heard.push(`${n.name}: ${text}`)
    }
  } as unknown as ReturnType<typeof sessions>
  const watch = teamWatch(
    () => [{ view, host }],
    () => undefined
  )
  let step = 0
  /** Both helpers go from step to step without a break, as a busy program does. */
  const work = () => {
    step++
    for (const n of [old, young].filter((x) => clients.has(x.id))) {
      const turns = hooksOf(view, n)
      const hook = (hook_event_name: string, tool_use_id: string): Hook => ({
        hook_event_name,
        tool_use_id,
        session_id: 's',
        tool_name: 'Bash'
      })
      turns.note(hook('PostToolUse', `${step - 1}`))
      turns.note(hook('PreToolUse', `${step}`))
      turns.edit(hook('PreToolUse', `${step}`))
    }
  }
  return {
    old,
    young,
    told,
    heard,
    view,
    boss,
    /** Percent of the week that is left, as the program's own status line tells it. */
    left: (n: number) =>
      observeStatusLimits({
        seven_day: { used_percentage: 100 - n, resets_at: Math.round(Date.now() / 1000) + 86400 }
      }),
    async run(seconds: number, read: () => Computer) {
      for (let i = 0; i < seconds; i++) {
        now.c = read()
        await watch(Date.now())
        work()
        await vi.advanceTimersByTimeAsync(1000)
      }
    },
    LOOK
  }
}

describe('memory is short while every helper goes from step to step', () => {
  beforeEach(() => {
    vi.resetModules()
    vi.useFakeTimers()
  })
  afterEach(() => vi.useRealTimers())
  it.each([
    ['the app inside Ubuntu on Windows', { wsl: full, memory: full, windows: empty }],
    ['a computer of its own', { memory: full }],
    ['a small computer', { memory: { total: 8 * gib, free: gib } }]
  ])('%s: the newest rests within a minute, the other goes on', async (_, memory) => {
    const w = await stand()
    await w.run(25, () => pc(memory))
    expect(w.young.state).toBe('Working')
    await w.run(35, () => pc(memory))
    expect(w.young).toMatchObject({ state: 'Paused', line: 'Paused: memory is short', cut: true })
    expect(w.old.state).toBe('Working')
    expect(w.told).toEqual([
      'New rests. Paused: memory is short. It goes on by itself; do not start it again.'
    ])
  })
  it("looks at closed helpers' copies one at a time, and again only after ten minutes", async () => {
    const t = await stand()
    for (const n of [t.old, t.young]) {
      Object.assign(n, { archived: true, task: { copy: { folder: n.id } } })
    }
    Object.assign(looks, { asked: 0, open: 0, most: 0 })
    await t.run(300, () => pc({ memory: empty }))
    expect(looks).toMatchObject({ asked: 2, most: 1 })
    await t.run(360, () => pc({ memory: empty }))
    expect(looks.asked).toBe(4)
  })

  it('"Only tell me" pauses nobody', async () => {
    const w = await stand('tell')
    await w.run(90, () => pc({ memory: full }))
    expect([w.old.state, w.young.state, w.told]).toEqual(['Working', 'Working', []])
  })
})

describe('a plan and free work, through the whole watch', () => {
  beforeEach(() => {
    vi.resetModules()
    vi.useFakeTimers()
  })
  afterEach(() => vi.useRealTimers())
  const roomy = () => pc({ memory: { total: 16 * gib, free: 14 * gib } })
  it('14% left pauses nobody; at 4% every helper on that plan rests after its step', async () => {
    const w = await stand()
    w.left(14)
    await w.run(30, roomy)
    expect([w.old.state, w.young.state]).toEqual(['Working', 'Working'])
    w.left(4)
    await w.run(15, roomy)
    for (const n of [w.old, w.young]) {
      expect(n).toMatchObject({
        state: 'Paused',
        line: 'Paused: the Claude plan is nearly used up (This week)'
      })
    }
  })
  it('asked without room, a manager still hears of the room that comes, once', async () => {
    const w = await stand()
    const { openWork } = await import('./open-work')
    w.left(60)
    // Nobody else is at work, and the manager rests.
    w.view.board.nodes.splice(2)
    Object.assign(w.boss, { state: 'Idle', completedTurn: true, ready: true, end: Date.now() })
    w.view.board.areas.push({
      id: 'a',
      manager: w.boss.id,
      name: 'Web pages',
      checks: ['Tent', 'Food'].map((text) => ({ id: text, text, state: 'open', revision: 0 }))
    })
    const ask = vi.fn()
    const both = async (seconds: number, read: () => Computer) => {
      for (let i = 0; i < seconds; i += 5) {
        await w.run(5, read)
        openWork(w.view, Date.now(), ask)
      }
    }
    await both(60, () => pc({ memory: full }))
    expect([ask.mock.calls.length, w.heard]).toEqual([1, []])
    await both(1200, roomy)
    expect(ask).toHaveBeenCalledTimes(1)
    expect(w.heard).toHaveLength(1)
    expect(w.heard[0]).toMatch(
      /^Web pages: 2 open items, nobody on them, room for \d+ more: “Tent”, “Food”\./
    )
  })
})
