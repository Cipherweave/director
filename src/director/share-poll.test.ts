import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Metric, Shares } from '../shared/agent-map/shares'
import { sharePoller } from './share-poll'
import { ordered, partPercent } from './ShareArc'

const reading = (metric: Metric): Shares => ({ metric, at: 1, percent: 23, parts: [] })

afterEach(() => vi.useRealTimers())

describe('share polling', () => {
  it('reads immediately, waits two seconds, then stops when released', async () => {
    vi.useFakeTimers()
    const read = vi.fn(async (metric: Metric) => reading(metric))
    const show = vi.fn()
    const stop = sharePoller()('memory', read, show)
    await vi.advanceTimersByTimeAsync(0)
    expect(read).toHaveBeenCalledTimes(1)
    expect(show).toHaveBeenCalledWith(reading('memory'))
    await vi.advanceTimersByTimeAsync(1999)
    expect(read).toHaveBeenCalledTimes(1)
    await vi.advanceTimersByTimeAsync(1)
    expect(read).toHaveBeenCalledTimes(2)
    stop()
    await vi.advanceTimersByTimeAsync(5000)
    expect(read).toHaveBeenCalledTimes(2)
  })

  it('waits for the old computer and metric, discarding their late answers', async () => {
    const poll = sharePoller()
    let finish!: (value: Shares) => void
    const show = vi.fn()
    const stop = poll('memory', () => new Promise((resolve) => (finish = resolve)), show)
    await Promise.resolve()
    stop()
    const read = vi.fn(async (metric: Metric) => reading(metric))
    const stopNext = poll('cpu', read, show)
    expect(read).not.toHaveBeenCalled()
    finish(reading('memory'))
    await vi.waitFor(() => expect(show).toHaveBeenCalledExactlyOnceWith(reading('cpu')))
    stopNext()
  })

  it('discards an answer with the wrong metric and shows failures without a number', async () => {
    vi.useFakeTimers()
    const show = vi.fn()
    const read = vi.fn().mockResolvedValueOnce(reading('disk')).mockRejectedValueOnce(new Error())
    const stop = sharePoller()('gpu', read, show)
    await vi.advanceTimersByTimeAsync(0)
    expect(show).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(2000)
    expect(show).toHaveBeenCalledExactlyOnceWith({ parts: [], note: 'Breakdown unavailable' })
    stop()
  })

  it('sorts named programs by size and puts special categories last', () => {
    expect(
      ordered([
        { key: 'unknown', name: 'Unknown', kind: 'unknown', percent: 23 },
        { key: 'system', name: 'System', kind: 'system', percent: 12 },
        { key: 'program', name: 'Program', kind: 'program', percent: 2 },
        { key: 'director', name: 'Director', kind: 'director', percent: 11 },
        { key: 'rest', name: 'Other programs', kind: 'rest', percent: 8 }
      ]).map((part) => part.key)
    ).toEqual(['director', 'program', 'rest', 'system', 'unknown'])
    expect(partPercent(0.001)).toBe('<0.1%')
  })
})
