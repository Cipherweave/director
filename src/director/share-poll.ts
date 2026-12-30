import type { Metric, Shares } from '../shared/agent-map/shares'

export type ShareReading = Pick<Shares, 'parts' | 'note'> & { percent?: number }

type Read = (metric: Metric) => Promise<Shares>

// A previous ring or computer can still have an answer on its way.
export function sharePoller() {
  let pending: Promise<unknown> | undefined
  return (metric: Metric, read: Read, show: (value: ShareReading) => void) => {
    let stopped = false
    let timer: ReturnType<typeof setTimeout>
    const schedule = () => {
      if (!stopped) timer = setTimeout(tick, 2000)
    }
    async function tick() {
      while (pending) await pending
      if (stopped) return
      const request = Promise.resolve()
        .then(() => (stopped ? undefined : read(metric)))
        .then((value) => {
          if (!stopped && value?.metric === metric) show(value)
        })
        .catch(() => {
          if (!stopped) show({ parts: [], note: 'Breakdown unavailable' })
        })
      pending = request
      await request
      pending = undefined
      schedule()
    }
    void tick()
    return () => {
      stopped = true
      clearTimeout(timer)
    }
  }
}
