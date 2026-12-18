import { useState, useEffect } from 'react'
import { Gauge as Meter, Clock3 } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Gauge, Limits } from './Meters'
import { free, gb, type Point } from '@/components/agent-map/ComputerMeters'
import { capacity, percent } from '../shared/agent-map/resources'
import { send, command } from './client'
import type { Sample, View } from './shared'
export function Strip({
  view,
  optimize,
  onCapacity
}: {
  view: View
  optimize: () => void
  onCapacity: (reason: string) => void
}) {
  const [fold, collapse] = useState(localStorage.getItem('fold') === '1')
  const [sample, show] = useState<Sample>()
  const [history, plot] = useState<Point[]>([])
  const [attempt, refresh] = useState(0)
  const [checking, check] = useState(false)
  const [report, tell] = useState('')
  const [offline, fail] = useState(false)
  useEffect(() => {
    let alive = true,
      busy = false
    async function read() {
      if (document.hidden || busy) {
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
        if (!alive || document.hidden) {
          return
        }
        fail(false)
        onCapacity(capacity(v))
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
    const tick = setInterval(read, 2000)
    document.addEventListener('visibilitychange', read)
    void read()
    return () => {
      alive = false
      clearInterval(tick)
      document.removeEventListener('visibilitychange', read)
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
            {plan && <div role="status">Speed · {plan.step}</div>}
            <div className="sys-grid">
              <Gauge
                name="Memory"
                value={percent(sample?.memory)}
                history={chart('memory')}
                extra={sample?.memory ? `${format(sample.memory.free)} free` : undefined}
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
          {!!view.board.nodes.length && (
            <button
              className="sys-go"
              disabled={checking}
              onClick={async () => {
                tell('')
                check(true)
                const programs = [
                  ...new Set(
                    view.board.nodes.filter((n) => !n.archived && !n.helper).map((n) => n.agent)
                  )
                ]
                const notes = await Promise.all(
                  programs.map(async (agent) => {
                    try {
                      const ok = await command<boolean>({ action: 'limits', agent })
                      return ok
                        ? ''
                        : agent === 'claude'
                          ? 'Claude did not return a window. Check /usage in the terminal.'
                          : 'Codex reported no windows.'
                    } catch (err) {
                      return String(err).split('Error: ').at(-1)
                    }
                  })
                )
                tell([...new Set(notes.filter(Boolean))].join(' '))
                check(false)
                refresh((v) => v + 1)
              }}
            >
              {checking ? 'Reading…' : 'Check'}
            </button>
          )}
        </div>
        <div className="sys-b" hidden={fold}>
          {!fold && report && <small className="report">{report}</small>}
          {!fold &&
            !report &&
            view.board.nodes.some((n) => n.agent === 'claude') &&
            !sample?.limits.some((l) => l.account === 'Claude') && (
              <small className="report">After Claude replies, use Check to read /usage.</small>
            )}
          {!fold &&
            (view.board.nodes.length && !sample?.limits.length ? (
              <div className="am-quotas">
                {!view.board.nodes.some((n) => n.agent === 'claude') && (
                  <small>Use Check to read Codex limits.</small>
                )}
              </div>
            ) : (
              <Limits limits={sample?.limits ?? []} now={sample?.at ?? 0} />
            ))}
        </div>
      </div>
    </div>
  )
}
