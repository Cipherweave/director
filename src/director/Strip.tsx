import { useState, useEffect } from 'react'
import { ChevronUp, ChevronDown, Clock3 } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { useSplit } from '@/components/agent-map/splits'
import { Tile, Limits, free, gb, type Point } from '@/components/agent-map/ComputerMeters'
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
  const split = useSplit('map')
  const [height, size] = useState(Number(localStorage.getItem('height')) || 220)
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
  function resize(h: number) {
    const px = Math.max(140, Math.min(460, h))
    size(px)
    localStorage.setItem('height', String(px))
  }
  const common = { history, retry: () => refresh((x) => x + 1) }
  const plan = view.plan
  const delta = sample?.diskDelta
  return (
    <div className="am-resources" style={{ height: fold ? 42 : height }}>
      {!fold && (
        <div
          className="am-size"
          role="separator"
          onDoubleClick={() => resize(220)}
          aria-label="Computer height"
          aria-valuenow={height}
          aria-valuemax={460}
          aria-valuemin={140}
          tabIndex={0}
          onKeyDown={(e) => {
            if (['ArrowUp', 'ArrowDown'].includes(e.key)) {
              resize(height + (e.key === 'ArrowUp' ? 10 : -10))
            }
          }}
          onPointerDown={(e) => e.currentTarget.setPointerCapture(e.pointerId)}
          onPointerMove={(e) => {
            if (e.currentTarget.hasPointerCapture(e.pointerId)) {
              resize(e.currentTarget.parentElement!.getBoundingClientRect().bottom - e.clientY)
            }
          }}
        />
      )}
      <div className="am-machine" style={{ flex: split.ratio }}>
        <header>
          <Button
            variant="ghost"
            size="sm"
            aria-expanded={!fold}
            onClick={() => {
              localStorage.setItem('fold', fold ? '0' : '1')
              collapse(!fold)
            }}
          >
            {fold ? <ChevronUp /> : <ChevronDown />}Computer
          </Button>
          <small>{offline ? 'Connection lost' : (sample?.summary ?? 'Reading…')}</small>
          {plan && !plan.done ? (
            <Button variant="outline" size="sm" onClick={() => send('cancel')}>
              Stop
            </Button>
          ) : (
            <Button variant="outline" size="sm" onClick={optimize}>
              Optimize
            </Button>
          )}
        </header>
        {!fold && (
          <div className="am-sensors">
            {plan && <div role="status">Speed · {plan.step}</div>}
            {offline && <Button onClick={common.retry}>Retry</Button>}
            <div className="am-grid">
              <Tile
                {...common}
                title="Memory"
                metric="memory"
                value={percent(sample?.memory)}
                miss={sample?.miss.memory ?? 0}
                extra={sample?.memory ? `${gb(sample.memory.free)} free` : undefined}
                info={
                  sample?.wsl
                    ? `Windows ${free(sample.windows)} · WSL ${free(sample.wsl)}`
                    : free(sample?.memory)
                }
              />
              <Tile
                {...common}
                title="CPU"
                metric="cpu"
                value={sample?.cpu}
                miss={sample?.miss.cpu ?? 0}
              />
              {sample?.gpu != null && (
                <Tile {...common} title="GPU" metric="gpu" value={sample.gpu} />
              )}
              <Tile
                {...common}
                title={sample?.wsl ? 'Disk C:' : 'Disk'}
                value={percent(sample?.disk)}
                miss={sample?.miss.disk ?? 0}
                info={free(sample?.disk)}
                extra={
                  sample?.disk
                    ? `${gb(sample.disk.free)} free${delta == null ? '' : ` · ${gb(Math.abs(delta))} ${delta < 0 ? 'less' : 'more'} than last week`}`
                    : undefined
                }
              />
            </div>
          </div>
        )}
      </div>
      <div className="am-allowance" style={{ flex: 1 - split.ratio }}>
        <header>
          <Clock3 size={16} />
          <strong>Limits</strong>
          <small>What is left</small>
          {!!view.board.nodes.length && (
            <Button
              variant="ghost"
              size="sm"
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
            </Button>
          )}
        </header>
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
  )
}
