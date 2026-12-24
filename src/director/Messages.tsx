import { memo } from 'react'
import { ClaudeIcon, OpenAIIcon } from '@/components/status-bar/accounts/provider-icons'
import { ChevronRight } from 'lucide-react'
import { Copy } from './Copy'
import { Files } from './Files'
import { Answer } from './Markdown'
import { Steps, continues, segments } from './Steps'
import type { Chat, Program } from './shared'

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
  /** Under the first answer: who works for this agent. */
  team?: { agents: Chat[]; pick: (id: string) => void }
}

/** Run by run the list of steps is made anew: it is the same while its steps are. */
const alike = (a: Row, b: Row) =>
  a.m === b.m &&
  a.live === b.live &&
  a.agent === b.agent &&
  a.goes === b.goes &&
  a.team === b.team &&
  a.steps?.length === b.steps?.length &&
  (a.steps ?? []).every((step, i) => step === b.steps![i])

/** Drawn again only when something in it changed: a long chat has thousands of them. */
const MessageRow = memo(function MessageRow({ m, steps, live, agent, goes, team }: Row) {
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
        <strong>{m.from}</strong>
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
              {n.name}
              <span>{n.messagePreview ?? n.messages[0]?.text.slice(0, 54) ?? n.line}</span>
              <ChevronRight />
            </button>
          ))}
        </div>
      )}
    </div>
  )
}, alike)

export function Messages({
  node,
  messages,
  earlier,
  agents,
  working,
  pick
}: {
  node: Chat
  messages: Message[]
  earlier: number
  agents: Chat[]
  working: boolean
  pick: (id: string) => void
}) {
  const first = messages.findIndex((m) => m.from === node.name && !m.command && !m.tool)
  const parts = segments(messages)
  return (
    <>
      {parts.map(({ index: i, m, steps }, at) => (
        <MessageRow
          key={m.key ?? i - earlier}
          m={m}
          steps={steps}
          live={
            steps &&
            (steps.some((s) => s.result === 'running') || (working && at === parts.length - 1))
          }
          agent={node.agent}
          goes={!steps && continues(parts, at)}
          team={i === first && agents.length > 0 ? { agents, pick } : undefined}
        />
      ))}
    </>
  )
}
