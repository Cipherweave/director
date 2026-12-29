import { expect, it, vi } from 'vitest'
import {
  parseLinuxMemory,
  receiveUbuntu,
  ubuntuMemory,
  reusable
} from '../main/memory/linux-reusable'
import { approval, finishedHelper } from './optimize-policy'
import { optimizer } from './optimize'
import { observeComputer } from './optimize-read'
import type { sessions } from './sessions'
import {
  trimPossible,
  suggestions,
  conclusion,
  facts,
  type Plan,
  type Reading
} from './optimize-report'
import { refusal } from './remote-rules'
import type { Chat, Sample, View } from './shared'

vi.mock('./optimize-read', () => ({ observeComputer: vi.fn(), updates: async () => [] }))

function sample(free = 2000000000): Sample {
  const memory = { free, total: 16000000000 }
  return {
    memory,
    windows: memory,
    wsl: { total: 8000000000, free: 3000000000, used: 50000000000 },
    at: 1,
    disk: { total: 120000000000, free: 30000000000 },
    cpu: 36,
    room: 2,
    summary: '',
    reason: 'memory',
    limits: [],
    miss: {},
    agents: []
  }
}
const before: Reading = {
  sample: sample(),
  detail: { windows: true, installed: true, volume: 'test', allocated: 70000000000 }
}
it('counts unused pages and reusable cache once, capped at available and expiring with the guest', () => {
  const ram = parseLinuxMemory(`MemTotal: 16000 kB
MemFree: 2000 kB
MemAvailable: 6500 kB
Buffers: 400 kB
Cached: 5000 kB
Shmem: 1500 kB
SReclaimable: 300 kB`)!
  expect(ram.cache).toBe(4300800)
  receiveUbuntu(ram, 1000)
  expect(reusable(ubuntuMemory(30000))).toBe(6348800)
  expect(ubuntuMemory(31000)).toBeUndefined()
  expect(reusable({ ...ram, cache: 0 })).toBe(2048000)
  expect(reusable({ ...ram, free: 512 })).toBe(512)
})
it('requires a current local action for the specific disk, independently of a helper approval', () => {
  const plan: Plan = {
    id: 'one',
    eligible: ['a'],
    readings: [before, before, before],
    ready: true,
    step: ''
  }
  expect(approval(plan, { action: 'task-update', text: 'yes', id: 'one' })).toBeUndefined()
  expect(approval(plan, { action: 'approve', text: 'yes', id: 'one' })).toBe('helpers')
  expect(approval(plan, { action: 'trimUbuntu', id: 'one' })).toBeUndefined()
  expect(approval(plan, { action: 'trimUbuntu', id: 'two', text: 'yes' })).toBeUndefined()
  expect(approval(plan, { action: 'trimUbuntu', id: 'one', text: 'yes' })).toBe('trim')
  expect(refusal('trimUbuntu', 'full')).toBeTruthy()
  expect(refusal('removeUpdates', 'full')).toBeTruthy()
})
it('compares allocation with guest use even for a much longer sparse file', () => {
  const sparse = { ...before.detail, logical: 291000000000, allocated: 51000000000 }
  expect(trimPossible({ ...before, detail: sparse })).toBe(false)
  expect(trimPossible({ ...before, detail: { ...sparse, allocated: undefined } })).toBe(false)
  expect(trimPossible(before)).toBe(true)
  expect(trimPossible({ ...before, detail: { ...before.detail, installed: false } })).toBe(false)
  expect(trimPossible({ detail: before.detail })).toBe(false)
})
it('only suggests recording when both readings qualify', () => {
  const check = (recording?: boolean, capture = 500000001) =>
    suggestions({ detail: { windows: true, recording, capture } }).recording
  expect([check(true), check(false), check(), check(true, 500000000)]).toEqual([
    true,
    false,
    false,
    false
  ])
})
it('never treats missing or mismatched memory readings or gains below 100 MB as a gain', () => {
  const after = { ...before, sample: sample(2099999999) }
  expect(conclusion(before, after, true)).toBe(
    'Nothing to free. The limit is Windows memory, 2.10 GB available.'
  )
  after.sample = sample(2100000000)
  expect(conclusion(before, after, true)).toContain('100 MB more')
  after.sample.miss.memory = 1
  expect(conclusion(before, after, true)).not.toContain('more')
  expect(facts(after).rows[0][1]).toBe('Unavailable')
  after.sample = sample(3000000000)
  after.sample.windows!.total = 32000000000
  expect(conclusion(before, after, true)).not.toContain('more')
})
it('keeps managers, busy helpers and unfinished work even when a row says Done', () => {
  const n = {
    id: 'a',
    session: 'one',
    completedTurn: true,
    parent: 'parent',
    state: 'Done',
    end: 123,
    task: { state: 'handed in', at: 100 }
  } as Chat
  const view = { board: { nodes: [n], areas: [] } } as unknown as View
  expect(finishedHelper(view, n)).toBe(true)
  expect(finishedHelper(view, { ...n, kept: true })).toBe(false)
  expect(finishedHelper(view, { ...n, tasks: 1 })).toBe(false)
  expect(finishedHelper(view, { ...n, task: { state: 'open', at: 200 } })).toBe(false)
})

it('scans with no board entry and closes a listed helper only with approval', async () => {
  vi.useFakeTimers()
  try {
    vi.mocked(observeComputer).mockResolvedValue(before)
    const n = {
      id: 'a',
      session: 'one',
      completedTurn: true,
      parent: 'director',
      state: 'Done',
      end: 123,
      task: { state: 'handed in', at: 100 }
    }
    const nodes = [{ id: 'director', messages: [] }, n]
    const view = { board: { nodes, areas: [] } } as unknown as View
    const finish = vi.fn(async () => ({ closed: n.id }))
    const host = {
      active: (id: string) => id === n.id,
      changing: () => false,
      team: { finish }
    } as unknown as ReturnType<typeof sessions>
    const scan = optimizer(view, host, () => undefined)
    scan.optimize()
    await vi.advanceTimersByTimeAsync(10000)

    expect(view.board.nodes).toHaveLength(2)
    expect(view.board.areas).toEqual([])
    expect(view.plan).toMatchObject({ ready: true, eligible: ['one'] })
    expect(finish).not.toHaveBeenCalled()

    scan.approve({ action: 'approve', id: view.plan?.id })
    expect(finish).toHaveBeenCalledExactlyOnceWith(n, 'Completed', true)
    await vi.advanceTimersByTimeAsync(20000)
    expect(view.plan?.done).toBe(true)
    expect(view.board.nodes).toHaveLength(2)
  } finally {
    vi.useRealTimers()
  }
})
