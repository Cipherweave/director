// One page for every agent on the board: who it is, under whom, what it does and what it costs,
// with the actions the map already has. It reads the same board as the map and draws its marks.
import { useState } from 'react'
import { X } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Logo, Mark, MEANS } from '../../design/agent-map/Rows'
import { called } from '../shared/agent-map/names'
import {
  duration,
  rowTime,
  timeWords,
  shownMark,
  rowMark,
  stepWords,
  waitWords,
  type RowMark
} from '../shared/agent-map/layers'
import { command, report, send } from './client'
import { withWaits } from './waits-for'
import type { Chat, View } from './shared'
import './agents.css'
import { useUnsent } from './unsent'

const FILTERS: (RowMark | 'all')[] = ['all', 'working', 'asks', 'idle', 'paused', 'failed', 'done']
const NAMES: Record<RowMark | 'all', string> = { all: 'All', ...MEANS }

const memory = (n: Chat) => (n.run?.memory ? `${(n.run.memory / 1024 ** 3).toFixed(1)} GB` : '–')
const lastStep = (n: Chat) =>
  (
    (waitWords(n) && n.waitsFor) ||
    stepWords(n)?.line ||
    n.line ||
    n.steps?.at(-1) ||
    n.output ||
    ''
  ).trim()

export function Agents({
  view,
  now,
  open,
  close
}: {
  view: View
  now: number
  open: (id: string) => void
  close: () => void
}) {
  const [filter, pick] = useState<RowMark | 'all'>('all')
  const [writing, write] = useState('')
  const { unsent, keep } = useUnsent()
  const box = (n: Chat) => `List, ${n.id}`
  const nodes = view.board.nodes
  const listed = nodes.filter(
    (n) =>
      (n.agent as string) !== 'task' &&
      (n.agent as string) !== 'more' &&
      !n.archived &&
      !n.removed &&
      !n.retired &&
      n.parent !== null
  )
  const rows = withWaits(view.board, listed)
  const count = (f: RowMark | 'all') => rows.filter((n) => f === 'all' || shownMark(n) === f).length
  const shown = rows.filter((n) => filter === 'all' || shownMark(n) === filter)
  const by = (id: string | null) => nodes.find((n) => n.id === id)
  const act = (name: string, n: Chat) => void command({ action: name, id: n.id }).catch(report)
  function post(n: Chat) {
    const text = unsent(box(n)).trim()
    if (text) {
      send('send', n.id, text)
    }
    keep(box(n), '')
    write('')
  }
  return (
    <div className="agents-page" role="region" aria-label="All agents">
      <header>
        <strong>Agents</strong>
        <small>{rows.length} on the board</small>
        <span className="grow" />
        <Button variant="ghost" size="icon-sm" aria-label="Close agents" onClick={close}>
          <X />
        </Button>
      </header>
      <div className="agents-filter" role="tablist" aria-label="Filter by state">
        {FILTERS.map((f) => (
          <button
            key={f}
            type="button"
            role="tab"
            aria-selected={filter === f}
            onClick={() => pick(f)}
            disabled={f !== 'all' && !count(f)}
          >
            {NAMES[f]} <small>{count(f)}</small>
          </button>
        ))}
      </div>
      <div className="agents-table" role="table">
        <div className="agents-head" role="row">
          <span>Agent</span>
          <span>Under</span>
          <span>State</span>
          <span>Checklist item</span>
          <span>Last step</span>
          <span>Model</span>
          <span>Memory</span>
          <span />
        </div>
        {shown.map((n) => {
          const above = by(n.parent)
          const under = above && called(above)
          const mark = shownMark(n)
          const step = stepWords(n)
          const held = n.state === 'Paused'
          return (
            <div key={n.id} className="agents-row" role="row" data-mark={mark}>
              <span className="agents-name" role="cell">
                <Mark mark={mark} says={n.stopped} />
                <span className="map-logo">
                  <Logo agent={n.agent} />
                </span>
                <button type="button" onClick={() => open(n.id)}>
                  {called(n)}
                </button>
              </span>
              <span role="cell" title={under}>
                {under ?? '–'}
                {n.remote ? <small> · {n.remote}</small> : null}
              </span>
              <span role="cell">
                {n.stopped ? 'Stopped' : (waitWords(n) ?? step?.state ?? MEANS[mark])}
                {rowMark(n) === 'working' && !waitWords(n) && (
                  <small title={timeWords(n, now)}> · {duration(rowTime(n, now))}</small>
                )}
              </span>
              <span role="cell" title={n.item}>
                {n.item || '–'}
              </span>
              <span role="cell" title={lastStep(n)}>
                {lastStep(n) || '–'}
              </span>
              <span role="cell" title={n.model}>
                {n.model && !/^default$/i.test(n.model) ? n.model : '–'}
              </span>
              <span role="cell">{memory(n)}</span>
              <span className="agents-acts" role="cell">
                {writing === n.id ? (
                  <>
                    <Input
                      autoFocus
                      value={unsent(box(n))}
                      aria-label={`Message to ${called(n)}`}
                      placeholder="Message"
                      onChange={(e) => keep(box(n), e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter') post(n)
                        if (e.key === 'Escape') (keep(box(n), ''), write(''))
                      }}
                    />
                    <Button size="xs" onClick={() => post(n)}>
                      Send
                    </Button>
                  </>
                ) : (
                  <>
                    <Button variant="ghost" size="xs" onClick={() => write(n.id)}>
                      Message
                    </Button>
                    {held ? (
                      <Button variant="ghost" size="xs" onClick={() => act('agentResume', n)}>
                        Resume
                      </Button>
                    ) : (
                      <Button
                        variant="ghost"
                        size="xs"
                        disabled={mark === 'done'}
                        onClick={() => act('agentPause', n)}
                      >
                        Pause
                      </Button>
                    )}
                    <Button
                      variant="ghost"
                      size="xs"
                      disabled={mark === 'done'}
                      onClick={() => act('agentStop', n)}
                    >
                      Stop
                    </Button>
                  </>
                )}
              </span>
            </div>
          )
        })}
        {!shown.length && <p className="agents-none">No agent is in this state.</p>}
      </div>
    </div>
  )
}
