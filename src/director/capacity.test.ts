import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { Computer } from '../shared/agent-map/resources'
const gib = 1024 ** 3
const now = vi.hoisted(() => ({ c: undefined as unknown }))
vi.mock('../main/memory/map-computer', () => ({ computer: async () => now.c }))
vi.mock('./footprint', () => ({ footprint: () => undefined }))

const ram = (free: number, more: Partial<Computer> = {}): Computer => ({
  at: Date.now(),
  memory: { total: 10 * gib, free },
  limits: [],
  agents: [],
  ...more
})
describe('the door every start goes through', () => {
  beforeEach(() => vi.resetModules())
  it('lets ten agents that start at once share no place', async () => {
    const { checkStart, releaseSlot, CapacityError } = await import('./capacity')
    now.c = ram(3 * gib)
    const all = await Promise.allSettled(
      Array.from({ length: 10 }, () => checkStart(false, false, { agent: 'claude' }))
    )
    const ok = all.filter((r) => r.status === 'fulfilled')
    expect(ok).toHaveLength(5)
    expect(new Set(ok.map((r) => r.value?.slot)).size).toBe(5)
    await expect(checkStart(false, false)).rejects.toBeInstanceOf(CapacityError)
    releaseSlot(ok[0].value?.slot)
    await expect(checkStart(false, false)).resolves.toHaveProperty('slot')
  })
  it('uses the same free memory threshold and allows an override from the window', async () => {
    const { checkStart } = await import('./capacity')
    now.c = ram(600 * 1024 ** 2)
    const reason = 'Not enough free memory. 600 MB available. At least 700 MB needed.'
    await expect(checkStart(false, false)).rejects.toThrow(reason)
    await expect(checkStart(true, false)).rejects.toThrow(reason)
    await expect(checkStart(false, true)).rejects.toThrow(reason)
    await expect(checkStart(true, true)).resolves.toBeTruthy()
  })
  it('reports a measured disk shortage even without a memory reading', async () => {
    const { checkStart } = await import('./capacity')
    now.c = ram(0, { memory: undefined, disk: { total: 100 * gib, free: gib / 2 } })
    await expect(checkStart(false, false)).rejects.toThrow(
      'Not enough disk space. 512 MB free. At least 1024 MB needed.'
    )
  })
  it('allows starts for both callers when memory is unknown and disk has space', async () => {
    const { checkStart } = await import('./capacity')
    now.c = ram(9 * gib, { memory: undefined })
    await expect(checkStart(false, false)).resolves.toHaveProperty('slot')
    await expect(checkStart(false, true)).resolves.toHaveProperty('slot')
  })
  it('reports plan limits without using them to refuse a start', async () => {
    const { checkStart } = await import('./capacity')
    const { observeStatusLimits } = await import('./usage')
    now.c = ram(9 * gib)
    observeStatusLimits({
      seven_day: { used_percentage: 100, resets_at: Date.now() / 1000 + 86400 }
    })
    const started = await checkStart(false, false, { agent: 'claude' })
    expect(started.limits).toContainEqual(expect.objectContaining({ account: 'Claude', left: 0 }))
  })
  it.each([
    ['Windows, a folder on Windows, an Ubuntu runs for something else', true, false, true, 'own'],
    ['Windows, a project in Ubuntu', true, true, true, 'ubuntu'],
    ['Windows without Ubuntu', true, undefined, false, 'own'],
    ['inside Ubuntu on Windows', false, undefined, true, 'ubuntu'],
    ['Linux or a Mac', false, undefined, false, 'own']
  ])('%s: whose memory an agent takes', async (_, onWindows, wsl, ubuntu, side) => {
    const { sideOf } = await import('./capacity')
    const data = { wsl: ubuntu ? { total: gib, free: gib } : undefined }
    expect(sideOf(wsl, data, onWindows)).toBe(side)
  })
  it('rows seen inside a session take no room of their own', async () => {
    const { measure, observedWork } = await import('./usage')
    now.c = ram(3 * gib)
    observedWork.add('x').add('y')
    expect((await measure()).room).toBe(4)
  })
})
