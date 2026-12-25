import { memo, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { ClaudeIcon, OpenAIIcon } from '@/components/status-bar/accounts/provider-icons'
import { ChevronRight } from 'lucide-react'
import { Copy } from './Copy'
import { Files } from './Files'
import { Answer } from './Markdown'
import { inParts, later, roughHeight } from './chat-parts'
import { Steps, continues, segments } from './Steps'
import type { Chat, Program } from './shared'
import { called } from '../shared/agent-map/names'

export function Logo({ name }: { name: Program }) {
  return name === 'claude' ? <ClaudeIcon size={16} /> : <OpenAIIcon size={16} />
}

type Message = Chat['messages'][number]
type Row = {
  m: Message
  /** A run of steps instead of words, and whether it still goes on. */
  steps?: Message[]
  live?: boolean
  agent: Program
  /** It goes on from the message before: no header of its own. */
  goes: boolean
  /** What the person calls the agent that wrote it. */
  by?: string
  /** Under the first answer: who works for this agent. */
  team?: { agents: Chat[]; pick: (id: string) => void }
}

/** Run by run the list of steps is made anew: it is the same while its steps are. */
const alike = (a: Row, b: Row) =>
  a.m === b.m &&
  a.live === b.live &&
  a.agent === b.agent &&
  a.goes === b.goes &&
  a.by === b.by &&
  a.team === b.team &&
  a.steps?.length === b.steps?.length &&
  (a.steps ?? []).every((step, i) => step === b.steps![i])

/** Drawn again only when something in it changed: a long chat has thousands of them. */
const MessageRow = memo(function MessageRow({ m, steps, live, agent, goes, by, team }: Row) {
  if (steps) {
    return <Steps steps={steps} live={!!live} />
  }
  if (m.speed) {
    return (
      <div className="speed-card">
        <strong>Speed</strong>
        <span>{m.text}</span>
        <small>
          Kept the Director, selected and always on agents, and anyone working, waiting or with open
          work.
        </small>
        <details>
          <summary>Details</summary>
          {m.speed}
        </details>
      </div>
    )
  }
  if (m.note) {
    return (
      <div className="carry">
        <span>{m.text}</span>
      </div>
    )
  }
  if (m.from === 'You') {
    return (
      <div className="user">
        <Files files={m.files} />
        {m.text}
        <Copy text={m.text} />
      </div>
    )
  }
  return (
    <div className="pair">
      <div className="author" hidden={goes}>
        <span className="maker">
          <Logo name={agent} />
        </span>
        <strong>{by ?? m.from}</strong>
        <small>
          {m.at
            ? new Date(m.at).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' })
            : ''}
        </small>
      </div>
      <Answer text={m.text} partial={m.partial} />
      <Copy text={m.text} />
      {team && (
        <div className="events">
          {team.agents.map((n) => (
            <button key={n.id} onClick={() => team.pick(n.id)}>
              <span className="maker">
                <Logo name={n.agent} />
              </span>
              {called(n)}
              <span>{n.messagePreview ?? n.messages[0]?.text.slice(0, 54) ?? n.line}</span>
              <ChevronRight />
            </button>
          ))}
        </div>
      )}
    </div>
  )
}, alike)

type Placed = Row & { at: number; id: string | number }

/**
 * Some messages in a row. Out of sight the browser leaves it out (surface.css), but it stays in the
 * page, so finding, marking and copying go through the whole chat. A part that was not there yet as
 * the chat opened keeps its place and is drawn when it comes near, or when nothing else is to do.
 */
const Part = memo(
  function Part({ rows, now }: { rows: Placed[]; now: boolean }) {
    const el = useRef<HTMLDivElement>(null)
    const [drawn, draw] = useState(now)
    const [late] = useState(!now)
    const height = useMemo(() => roughHeight(rows), [rows])
    useLayoutEffect(() => {
      const part = el.current
      if (drawn || !part) {
        return
      }
      const show = () => draw(true)
      const stop = later(show)
      part.addEventListener('contentvisibilityautostatechange', near)
      function near(e: Event) {
        if (!(e as ContentVisibilityAutoStateChangeEvent).skipped) {
          show()
        }
      }
      return () => {
        stop()
        part.removeEventListener('contentvisibilityautostatechange', near)
      }
    }, [drawn])
    return (
      <div
        ref={el}
        className="part"
        data-late={late || undefined}
        data-end={now || undefined}
        style={{
          containIntrinsicBlockSize: `auto ${height}px`,
          height: drawn ? undefined : height
        }}
      >
        {drawn && rows.map(({ id, at: _, ...row }) => <MessageRow key={id} {...row} />)}
      </div>
    )
  },
  (a, b) =>
    a.now === b.now &&
    a.rows.length === b.rows.length &&
    a.rows.every((row, i) => row.id === b.rows[i].id && alike(row, b.rows[i]))
)
/** So many parts at the end are always drawn: more than the largest window shows. */
const FIRST = 3

export function Messages({
  node,
  messages,
  earlier,
  agents,
  by,
  working,
  pick
}: {
  node: Chat
  messages: Message[]
  earlier: number
  agents: Chat[]
  /** What the person calls a writer, if not by its name. */
  by: (from: string) => string | undefined
  working: boolean
  pick: (id: string) => void
}) {
  const first = messages.findIndex((m) => m.from === node.name && !m.command && !m.tool)
  const list = segments(messages)
  // A helper's page gets its older messages right after its task: counted from the one that stood
  // there at first.
  const origin = useRef<string>(undefined)
  const found = origin.current ? messages.findIndex((m) => m.key === origin.current) : -1
  if (found < 1) {
    origin.current = messages[1]?.key
  }
  const front = earlier || Math.max(0, found - 1)
  const parts = inParts(
    list.map(({ index: i, m, steps }, at): Placed => ({
      id: m.key ?? i - earlier,
      at: i - front,
      m,
      steps,
      live:
        steps && (steps.some((s) => s.result === 'running') || (working && at === list.length - 1)),
      agent: node.agent,
      goes: !steps && continues(list, at),
      by: by(m.from),
      team: i === first && agents.length > 0 ? { agents, pick } : undefined
    }))
  )
  return parts.map(({ id, rows }, i) => (
    <Part key={id} rows={rows} now={i >= parts.length - FIRST} />
  ))
}
