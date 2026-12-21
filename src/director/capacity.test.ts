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
    now.c = ram(4.5 * gib)
    const all = await Promise.allSettled(
      Array.from({ length: 10 }, () => checkStart(false, false, { agent: 'claude' }))
    )
    const ok = all.filter((r) => r.status === 'fulfilled')
    expect(ok).toHaveLength(4)
    expect(new Set(ok.map((r) => r.value?.slot)).size).toBe(4)
    await expect(checkStart(false, false)).rejects.toBeInstanceOf(CapacityError)
    releaseSlot(ok[0].value?.slot)
    await expect(checkStart(false, false)).resolves.toMatchObject({ room: 0 })
  })
  it("forces only the person's own click, which may also use the reserve", async () => {
    const { checkStart } = await import('./capacity')
    now.c = ram(2 * gib)
    await expect(checkStart(true, false)).rejects.toThrow(/stays free for your own programs/)
    await expect(checkStart(false, true)).resolves.toBeTruthy()
    vi.resetModules()
    const again = await import('./capacity')
    now.c = ram(0.5 * gib)
    await expect(again.checkStart(false, true)).rejects.toThrow(/free memory/)
    await expect(again.checkStart(true, true)).resolves.toBeTruthy()
  })
  it('lets no agent start on a reading without memory, but the person may', async () => {
    const { checkStart } = await import('./capacity')
    now.c = ram(9 * gib, { memory: undefined })
    await expect(checkStart(false, false)).rejects.toThrow(/Waiting/)
    await expect(checkStart(false, true)).resolves.toBeTruthy()
  })
  it('counts the limits as they are now, not as they were at the last memory reading', async () => {
    const { checkStart } = await import('./capacity')
    const { observeStatusLimits } = await import('./usage')
    const week = (used_percentage: number) =>
      observeStatusLimits({ seven_day: { used_percentage, resets_at: Date.now() / 1000 + 86400 } })
    now.c = ram(9 * gib)
    week(84)
    await expect(checkStart(false, false, { agent: 'claude' })).resolves.toBeTruthy()
    week(86)
    await expect(checkStart(false, false, { agent: 'claude' })).rejects.toThrow(/14% left/)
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
    now.c = ram(4.5 * gib)
    observedWork.add('x').add('y')
    expect((await measure()).room).toBe(4)
  })
})
