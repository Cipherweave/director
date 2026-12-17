import { useSplit } from './splits'
import { useState, useEffect } from 'react'
import { ChevronDown, ChevronUp, Clock3 } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'
import { createNonSecureContextUuid } from '../../../../shared/identifiers/non-secure-context-uuid'
import { alarms, percent, type Resources } from '../../../../shared/agent-map/resources'
import type { AgentBoard } from '../../../../shared/agent-map/types'
import { sendStructuredAgentSessionMessage } from '../native-chat/session/structured/delivery/structured-agent-session-message-sender'
import { finished } from './retirement'
import { releaseNode, type Pin } from './service'
import './computer.css'

import { gb, free, gain, Tile, Limits, type Point } from './ComputerMeters'
import { createPortal } from 'react-dom'
type Job = { title: string; before: Resources; stop?: boolean }
export function Computer({
  pin,
  board,
  selected,
  offline
}: {
  pin: Pin
  board: AgentBoard
  selected: string
  offline: boolean
}) {
  const key = `agentMap.speed.${pin.run}`
  const [job, update] = useState<Job | undefined>(
    () => JSON.parse(sessionStorage.getItem(key) ?? 'null') ?? undefined
  )
  const [msg, note] = useState('')
  const [sample, show] = useState<Resources>()
  const [points, plot] = useState<Point[]>([])
  const [lost, fail] = useState(false)
  const [attempt, refresh] = useState(0)
  const [fold, collapse] = useState(localStorage.getItem('agentMap.fold') === '1')
  const [height, size] = useState(Number(localStorage.getItem('agentMap.height')) || 220)
  const split = useSplit('map')
  const sessionId = board.nodes[0].session
  const speed =
    job &&
    board.nodes.find((n) => n.name === job.title && n.parent === board.nodes[0].id && !n.helper)
  const [ending, finish] = useState(false)
  const candidates = board.nodes.filter(
    (n) => n.id !== speed?.id && finished(board, n, selected, sample?.at ?? 0)
  )
  function save(v?: Job) {
    if (v) {
      sessionStorage.setItem(key, JSON.stringify(v))
    } else {
      sessionStorage.removeItem(key)
    }
    update(v)
  }
  function tell(text: string) {
    const sent =
      sessionId &&
      sendStructuredAgentSessionMessage({
        target: pin.target,
        sessionId,
        text,
        delivery: 'queue-if-active',
        callerKeepsText: true
      })
    if (!sent) {
      note('Director unavailable')
      return false
    }
    void sent.outcome.then((result) => {
      if (result !== 'recorded') {
        note('Check delivery in Director chat')
      }
    })
    return true
  }
  function start() {
    if (job || !sample || sessionStorage.getItem(key)) {
      return
    }
    const title = `Speed ${createNonSecureContextUuid()}`
    const text = `Make the computer faster. Announce the start in a sentence. Check "$DIRECTOR_CLI" orchestration resources --json. If there is room start one read-only worker in this run with --task-title "${
      title
    }". First list memory, CPU and disk use. Report steps with task-update --note. Only propose releasing finished agents of this run via the Computer panel. Make no changes, stop nothing, and list all other suggestions for review here. Report measured changes after a fresh reading in one sentence.`
    if (tell(text)) {
      save({ title, before: sample })
      note('')
    }
  }
  async function stop() {
    if (!job || ending) {
      return
    }
    finish(true)
    try {
      if (speed) {
        await callRuntimeRpc(
          pin.target,
          'orchestration.workerStop',
          { dispatch: speed.id },
          { orchestrationRequestId: createNonSecureContextUuid() }
        )
      } else if (!tell(`Cancel the pending request for ${job.title}. Do not launch it.`)) {
        return
      }
      save({ ...job, stop: true })
      note('Stop requested')
    } catch {
      note('Could not confirm stop')
    } finally {
      finish(false)
    }
  }
  async function approve() {
    if (ending || !job) {
      return
    }
    finish(true)
    try {
      for (const n of candidates) {
        if (finished(board, n, selected, sample?.at ?? 0) && !(await releaseNode(pin, n))) {
          note('Release not confirmed')
          return
        }
      }
      note('Released finished workers')
    } catch {
      note('Release not confirmed')
    } finally {
      finish(false)
    }
  }
  useEffect(() => {
    if (job && speed?.end && sample && sample.at >= speed.end && !lost) {
      note(`${job.stop ? 'Stopped' : 'Speed'} · ${gain(job.before, sample)}`)
      sessionStorage.removeItem(key)
      update(undefined)
    }
  }, [job, speed, sample, lost, key])
  useEffect(() => {
    let disposed = false,
      busy = false
    async function read() {
      if (busy || document.hidden || disposed) {
        return
      }
      busy = true
      const timer = setTimeout(() => {
        if (!disposed) {
          fail(true)
        }
      }, 5500)
      try {
        const v = await callRuntimeRpc<Resources>(
          pin.target,
          'orchestration.resources',
          {},
          { background: true }
        )
        if (disposed || document.hidden) {
          return
        }
        fail(false)
        show(v)
        plot((prev) =>
          [
            ...prev.filter((p) => v.at - p.at < 600000 && p.at < v.at),
            { at: v.at, cpu: v.cpu, gpu: v.gpu, memory: percent(v.memory) }
          ].slice(-300)
        )
        if (!sessionId || offline) {
          return
        }
        const messages: string[] = []
        for (const [level, message] of alarms(v)) {
          const id = `agentMap.alarm.${pin.run}.${level}`
          if (!message) {
            sessionStorage.removeItem(id)
          } else if (!sessionStorage.getItem(id)) {
            messages.push(message)
            sessionStorage.setItem(id, '1')
          }
        }
        if (messages.length) {
          const sent = sendStructuredAgentSessionMessage({
            target: pin.target,
            sessionId,
            text: `${messages.join('. ')}. ${v.summary}`,
            delivery: 'queue-if-active'
          })
          if (!sent) {
            note('Alert could not reach Director')
          }
        }
      } catch {
        if (!disposed) {
          fail(true)
        }
      } finally {
        clearTimeout(timer)
        busy = false
      }
    }
    const wake = () => {
      if (!document.hidden) {
        void read()
      }
    }
    const interval = setInterval(wake, 2000)
    document.addEventListener('visibilitychange', wake)
    wake()
    return () => {
      disposed = true
      clearInterval(interval)
      document.removeEventListener('visibilitychange', wake)
    }
  }, [pin, attempt, sessionId, offline])
  const retry = () => refresh((x) => x + 1)
  const common = { history: points, retry }
  const tree = job && !speed ? document.querySelector('.agent-map-panel .am-tree') : null
  const status = job ? (job.stop ? 'Stop requested' : speed?.line || 'Waiting for Director') : msg
  function resize(v: number) {
    const h = Math.max(140, Math.min(450, v))
    size(h)
    localStorage.setItem('agentMap.height', String(h))
  }
  return (
    <div className="am-resources" style={{ height: fold ? 42 : height }}>
      {tree &&
        createPortal(
          <div className="am-speed" role="status">
            <strong>Speed</strong> · {status}
          </div>,
          tree
        )}
      {!fold && (
        <div
          className="am-size"
          role="separator"
          aria-label="Computer height"
          aria-valuenow={height}
          aria-valuemin={140}
          aria-valuemax={450}
          tabIndex={0}
          onKeyDown={(e) => {
            if (['ArrowDown', 'ArrowUp'].includes(e.key)) {
              e.preventDefault()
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
              collapse(!fold)
              localStorage.setItem('agentMap.fold', fold ? '0' : '1')
            }}
          >
            {fold ? <ChevronUp /> : <ChevronDown />}Computer
          </Button>
          <small>{lost ? 'Not available' : sample?.summary}</small>
          {job ? (
            <Button
              variant="ghost"
              size="sm"
              disabled={ending}
              onClick={() => (job.stop && !speed ? (save(), note('')) : void stop())}
            >
              {job.stop && !speed ? 'Dismiss' : 'Stop'}
            </Button>
          ) : (
            <Button
              variant="outline"
              size="sm"
              disabled={offline || lost || !sample?.room}
              onClick={start}
            >
              Optimize
            </Button>
          )}
        </header>
        {!fold && (
          <div className="am-sensors">
            {status && (
              <div role="status">
                {job ? 'Speed · ' : ''}
                {status}
                {job && !!candidates.length && (
                  <Button size="sm" disabled={ending || offline} onClick={() => void approve()}>
                    Approve release of {candidates.map((n) => n.name).join(', ')}
                  </Button>
                )}
              </div>
            )}
            {lost ? (
              <Button variant="ghost" onClick={retry}>
                Not available · Retry
              </Button>
            ) : sample ? (
              <div className="am-grid">
                <Tile
                  {...common}
                  metric="memory"
                  title="Memory"
                  value={percent(sample.memory)}
                  extra={sample.memory ? `${gb(sample.memory.free)} free` : undefined}
                  info={
                    sample.wsl
                      ? `Windows ${free(sample.windows)} · WSL ${free(sample.wsl)}`
                      : free(sample.memory)
                  }
                />
                <Tile {...common} metric="cpu" title="CPU" value={sample.cpu} />
                {sample.gpu != null && (
                  <Tile {...common} metric="gpu" title="GPU" value={sample.gpu} />
                )}
                <Tile
                  {...common}
                  title={sample.wsl ? 'Disk C:' : 'Disk'}
                  value={percent(sample.disk)}
                  info={free(sample.disk)}
                  extra={
                    sample.disk
                      ? `${gb(sample.disk.free)} free${
                          sample.diskDelta == null
                            ? ''
                            : ` · ${gb(Math.abs(sample.diskDelta))}${sample.diskDelta < 0 ? ' less' : ' more'} than last week`
                        }`
                      : ''
                  }
                />
              </div>
            ) : (
              <small>Reading computer…</small>
            )}
          </div>
        )}
      </div>
      <div className="am-allowance" style={{ flex: 1 - split.ratio }}>
        <header>
          <Clock3 size={16} />
          <strong>Limits</strong>
          <small>What is left</small>
        </header>
        {!fold &&
          (lost ? (
            <Button variant="ghost" onClick={retry}>
              Retry
            </Button>
          ) : (
            <Limits limits={sample?.limits ?? []} now={sample?.at ?? 0} />
          ))}
      </div>
    </div>
  )
}
