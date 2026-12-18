import { useState, useEffect } from 'react'
import { Gauge as Meter, RefreshCw, Clock3 } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Gauge, Limits } from './Meters'
import { free, gb, type Point } from '@/components/agent-map/ComputerMeters'
import { capacity, percent } from '../shared/agent-map/resources'
import { send, command } from './client'
import { missingReading, type Sample, type View } from './shared'
export function Strip({
  view,
  now,
  optimize,
  onCapacity
}: {
  now: number
  view: View
  optimize: () => void
  onCapacity: (reason: string) => void
}) {
  const [fold, collapse] = useState(localStorage.getItem('fold') === '1')
  const [sample, show] = useState<Sample>()
  const [history, plot] = useState<Point[]>([])
  const [attempt, refresh] = useState(0)
  const [checking, check] = useState(false)

  const [offline, fail] = useState(false)
  useEffect(() => {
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
        const reason = capacity(v)
        onCapacity(reason.startsWith('Waiting') ? missingReading : reason)
        show(v)
        plot((prev) =>
          [
            ...prev.filter((p) => v.at - p.at < 600000 && p.at < v.at),
            { at: v.at, cpu: v.cpu, memory: percent(v.memory), gpu: v.gpu }
          ].slice(-300)
        )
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
  }, [attempt, onCapacity])
  const plan = view.plan
  const delta = sample?.diskDelta
  const retry = () => refresh((x) => x + 1)
  const chart = (k: keyof Point) => history.map((p) => ({ at: p.at, v: p[k] }))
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
          {plan && !plan.done ? (
            <button className="sys-go" onClick={() => send('cancel')}>
              Stop
            </button>
          ) : (
            <button className="sys-go" onClick={optimize}>
              Optimize
            </button>
          )}
        </div>
        {!fold && (
          <div className="sys-b">
            <div className="sys-note">
              <b>{offline ? 'Connection lost' : (sample?.summary.split(' · ')[0] ?? 'Reading…')}</b>
              <small>
                {sample?.reason === 'memory' && (percent(sample.memory) ?? 0) >= 75
                  ? 'Memory is nearly full'
                  : sample?.reason}
              </small>
              {offline && <Button onClick={retry}>Retry</Button>}
            </div>
            {sample?.diskChange && <div role="status">{sample.diskChange}</div>}
            {plan && !plan.done && <div role="status">Speed · {plan.step}</div>}
            <div className="sys-grid">
              <Gauge
                name="Memory"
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
                value={sample?.cpu}
                history={chart('cpu')}
                extra={`${navigator.hardwareConcurrency} cores`}
                retry={retry}
              />
              {sample?.gpu != null && (
                <Gauge
                  name="GPU"
                  value={sample.gpu}
                  extra={sample.gpuTemperature != null ? `${sample.gpuTemperature} °C` : undefined}
                  history={chart('gpu')}
                />
              )}
              <Gauge
                name={sample?.windows ? 'Disk C:' : 'Disk'}
                value={percent(sample?.disk)}
                info={free(sample?.disk)}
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
          <small>What is left</small>
          {!!view.available.length && (
            <button
              aria-label="Refresh limits"
              title="Refresh limits"
              className="sys-go refresh"
              aria-busy={checking || view.available.some((a) => view.quotas?.[a]?.busy)}
              disabled={
                checking || view.available.every((a) => (view.quotas?.[a]?.next ?? 0) > now)
              }
              onClick={async () => {
                check(true)
                try {
                  await Promise.all(
                    view.available.map((agent) => command({ action: 'limits', agent }))
                  )
                  retry()
                } catch {
                  fail(true)
                } finally {
                  check(false)
                }
              }}
            >
              <RefreshCw size={14} />
            </button>
          )}
        </div>
        <div className="sys-b" hidden={fold}>
          {!fold && <Limits view={view} limits={sample?.limits ?? []} now={now} />}
        </div>
      </div>
    </div>
  )
}
