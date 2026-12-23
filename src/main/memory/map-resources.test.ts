import { describe, expect, it } from 'vitest'
import { assess, alarms, percent } from '../../shared/agent-map/resources'
import { limitsReader } from './map-limits'
import type { ProviderRateLimits } from '../../shared/agent-usage/rate-limits/rate-limit-types'
const gib = 1024 ** 3
const host = { at: 1, memory: { total: 10 * gib, free: 9 * gib }, cpu: 0, limits: [], agents: [] }
describe('worker capacity', () => {
  it('counts only what is free above the reserve', () => {
    // 1 GB stays free, 8 GB at 500 MB each.
    expect(assess(host).room).toBe(16)
    expect(assess({ ...host, memory: { total: 10 * gib, free: 4 * gib } }).room).toBe(6)
    expect(assess({ ...host, memory: { total: 10 * gib, free: 0.9 * gib } }).room).toBe(0)
    expect(assess({ ...host, cpu: 98 }).room).toBe(16)
    expect(assess({ ...host, memory: undefined }).room).toBe(0)
  })
  it('lets an empty plan stop a start only when a share of it is kept for the person', () => {
    const limits = [
      { account: 'Claude', window: 'Today', left: 0, reset: null, at: 1, stale: false }
    ]
    expect(assess({ ...host, limits }).room).toBe(16)
    expect(assess({ ...host, limits }, { keep: 10 })).toMatchObject({ room: 0, reason: 'limits' })
  })
  it('marks red through saturation and clears after recovery', () => {
    expect(percent({ total: 1, free: 1 })).toBe(0)
    expect(percent({ total: 1, free: 0 })).toBe(100)
    expect(alarms(assess({ ...host, cpu: 90 })).get('CPU')).toBe('CPU at 90.0%')
    expect(alarms(assess(host)).get('CPU')).toBe('')
  })
  it('requires three provider readings and drops windows as soon as they disappear', () => {
    const read = limitsReader()
    const quota = (usedPercent: number, windowMinutes = 10080) => ({
      usedPercent,
      windowMinutes,
      resetsAt: 10000000,
      resetDescription: null
    })
    const provider: ProviderRateLimits = {
      provider: 'codex',
      session: quota(30, 300),
      weekly: quota(80),
      status: 'ok',
      updatedAt: 1,
      error: null
    }
    expect(read({ codex: provider }, 1)).toHaveLength(2)
    const one = { ...provider, session: null, weekly: quota(83), updatedAt: 60001 }
    expect(read({ codex: one }, 60001)).toMatchObject([
      { window: 'This week', left: 17, out: undefined }
    ])
    expect(read({ codex: one }, 70001)[0].out).toBeUndefined()
    expect(read({ codex: { ...one, weekly: quota(86), updatedAt: 120001 } }, 120001)[0].out).toBe(
      400001
    )
    expect(read({ codex: one }, 2000000)[0].stale).toBe(true)
    expect(read({ codex: null }, 2000001)).toEqual([])
  })
})
