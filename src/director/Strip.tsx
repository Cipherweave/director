import { useState, useEffect, useRef } from 'react'
import { Spinner } from '../../design/agent-map/Spinner'
import { Gauge as Meter, RefreshCw, Clock3 } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Gauge, Limits } from './Meters'
import { free, gb, type Point } from '@/components/agent-map/ComputerMeters'
import { diskCapacity, percent } from '../shared/agent-map/resources'
import { OptimizePanel } from './OptimizePanel'
import { command } from './client'
import { PanelSize } from './PanelSize'
import { arriving } from './Remote'
import type { Sample, View } from './shared'
/** The last readings of each computer: its tab shows them again at once, and never another one's. */
const last = new Map<string, { sample: Sample; history: (Point & { diskMBps?: number })[] }>()
export function Strip({
  view,
  unseen,
  now,
  optimize,
  onCapacity
}: {
  now: number
  view: View
  /** Nothing is known of this computer yet. */
  unseen?: string
  optimize: () => void
  onCapacity: (reason: string) => void
}) {
  const [fold, collapse] = useState(localStorage.getItem('fold') === '1')
  const which = view.remote ? view.board.run : ''
  const [sample, show] = useState(last.get(which)?.sample)
  const [history, plot] = useState(last.get(which)?.history ?? [])
  const kept = useRef(history)
  const [attempt, refresh] = useState(0)
  const [checking, check] = useState(false)

  const [offline, fail] = useState(false)
  // A tab for another computer that is not connected has no readings to lose.
  const away = !!view.remote && (view.remote.state !== 'live' || !view.remote.fresh)
  const coming = !!view.remote && arriving(view.remote)
  useEffect(() => {
    if (away) {
      return
    }
    fail(false)
    let alive = true,
      busy = false
    let tick: ReturnType<typeof setInterval>
    const schedule = () => {
      clearInterval(tick)
      tick = setInterval(read, document.hidden || !document.hasFocus() ? 10000 : 2000)
      void read()
    }
    async function read() {
      if (busy) {
        return
      }
      busy = true
      const timer = setTimeout(() => {
        if (alive) {
          fail(true)
        }
      }, 13000)
      try {
        const v = await command<Sample>({ action: 'sample' })
        if (!alive) {
          return
        }
        fail(false)
        onCapacity(diskCapacity(v))
        show(v)
        kept.current = [
          ...kept.current.filter((p) => v.at - p.at < 600000 && p.at < v.at),
          { at: v.at, cpu: v.cpu, memory: percent(v.memory), gpu: v.gpu, diskMBps: v.diskMBps }
        ].slice(-300)
        plot(kept.current)
        last.set(which, { sample: v, history: kept.current })
        if (last.size > 8) {
          last.delete(last.keys().next().value!)
        }
      } catch {
        if (alive) {
          fail(true)
        }
      } finally {
        clearTimeout(timer)
        busy = false
      }
    }
    document.addEventListener('visibilitychange', schedule)
    window.addEventListener('focus', schedule)
    window.addEventListener('blur', schedule)
    schedule()
    return () => {
      alive = false
      clearInterval(tick)
      document.removeEventListener('visibilitychange', schedule)
      window.removeEventListener('focus', schedule)
      window.removeEventListener('blur', schedule)
    }
  }, [attempt, onCapacity, away, which])
  const plan = view.plan
  const delta = sample?.diskDelta
  const room = sample?.room
  const roomText =
    room == null ? undefined : `Room for ${room} more ${room === 1 ? 'agent' : 'agents'}`
  const diskWarning = sample && diskCapacity(sample)
  // Not connected, or before the first answer, there is nothing to try again.
  const retry = away || (!sample && !offline) ? undefined : () => refresh((x) => x + 1)
  const chart = (k: keyof Point | 'diskMBps') => history.map((p) => ({ at: p.at, v: p[k] }))
  const format = (n: number) => gb(n).replace('.0 GB', ' GB')
  return (
    <div className="sys" data-fold={fold}>
      <div className="sys-a">
        <div className="sys-h">
          <Meter />
          <span>
            <button
              aria-expanded={!fold}
              onClick={() => {
                localStorage.setItem('fold', fold ? '0' : '1')
                collapse(!fold)
              }}
            >
              Computer
            </button>
          </span>
          <OptimizePanel key={view.board.run} view={view} start={optimize} />
          <PanelSize id="sys" />
        </div>
        {!fold && (
          <div className="sys-b">
            <div className="sys-note">
              <b>
                {away
                  ? (unseen ?? (coming ? 'Reconnecting…' : 'Not connected'))
                  : offline
                    ? 'Connection lost'
                    : sample
                      ? roomText
                      : 'Reading…'}
              </b>
              {diskWarning && <small>{diskWarning}</small>}
              {offline && !away && <Button onClick={retry}>Retry</Button>}
            </div>
            {sample?.diskChange && <div role="status">{sample.diskChange}</div>}
            {plan && <div role="status">{plan.result ?? plan.step}</div>}
            <div className="sys-grid">
              <Gauge
                name="Memory"
                key={`Memory:${which}:${away}`}
                metric={away ? undefined : 'memory'}
                computer={which}
                value={percent(sample?.memory)}
                history={chart('memory')}
                extra={sample?.memory ? `${format(sample.memory.free)} free` : undefined}
                more={
                  sample?.standby != null && sample.zero != null
                    ? `${format(sample.zero)} free and zero · ${format(sample.standby)} standby`
                    : undefined
                }
                info={
                  sample?.wsl
                    ? `Windows ${free(sample.windows)} · WSL ${free(sample.wsl)}`
                    : free(sample?.memory)
                }
                retry={retry}
              />
              <Gauge
                name="CPU"
                key={`CPU:${which}:${away}`}
                metric={away ? undefined : 'cpu'}
                computer={which}
                value={sample?.cpu}
                history={chart('cpu')}
                extra={view.remote ? undefined : `${navigator.hardwareConcurrency} cores`}
                retry={retry}
              />
              {sample?.gpu != null && (
                <Gauge
                  name="GPU"
                  key={`GPU:${which}:${away}`}
                  metric={away ? undefined : 'gpu'}
                  computer={which}
                  value={sample.gpu}
                  extra={
                    [
                      // Task Manager lists every adapter: the gauge is the busiest, this is the next.
                      (sample.gpus?.[1] ?? 0) >= 1 ? `other ${Math.round(sample.gpus![1])}%` : '',
                      sample.gpuTemperature != null ? `${sample.gpuTemperature} °C` : ''
                    ]
                      .filter(Boolean)
                      .join(' · ') || undefined
                  }
                  history={chart('gpu')}
                />
              )}
              <Gauge
                name="Disk"
                key={`Disk:${which}:${away}`}
                metric={away ? undefined : 'disk'}
                computer={which}
                value={percent(sample?.disk)}
                history={chart('diskMBps')}
                activity
                info={[sample?.disk?.folder, free(sample?.disk)].filter(Boolean).join(' · ')}
                extra={sample?.disk ? `${format(sample.disk.free)} free` : undefined}
                more={
                  delta == null
                    ? ''
                    : `${format(Math.abs(delta))} ${delta < 0 ? 'less' : 'more'} than last week`
                }
                retry={retry}
              />
            </div>
          </div>
        )}
      </div>
      <div className="sys-c">
        <div className="sys-h">
          <Clock3 />
          <span>Limits</span>
          {!!view.available.length && (
            <button
              aria-label="Refresh limits"
              title="Refresh limits"
              className="sys-go refresh"
              aria-busy={checking || view.available.some((a) => view.quotas?.[a]?.busy)}
              disabled={checking}
              onClick={async () => {
                check(true)
                try {
                  await Promise.all([
                    ...view.available.map((agent) => command({ action: 'limits', agent })),
                    // Numbers seconds old need no reading: the press is answered all the same.
                    new Promise((done) => setTimeout(done, 600))
                  ])
                  retry?.()
                } catch {
                  fail(true)
                } finally {
                  check(false)
                }
              }}
            >
              {checking || view.available.some((a) => view.quotas?.[a]?.busy) ? (
                <Spinner />
              ) : (
                <RefreshCw size={14} />
              )}
            </button>
          )}
          {checking && <small role="status">Updating</small>}
          <PanelSize id="limits" />
        </div>
        <div className="sys-b" hidden={fold}>
          {!fold && unseen && <div className="muted">{unseen}</div>}
          {!fold && <Limits view={view} limits={sample?.limits ?? []} now={now} />}
        </div>
      </div>
    </div>
  )
}
