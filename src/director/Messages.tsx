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

export function Messages({
  node,
  messages,
  earlier,
  agents,
  working,
  pick
}: {
  node: Chat
  messages: Chat['messages']
  earlier: number
  agents: Chat[]
  working: boolean
  pick: (id: string) => void
}) {
  const first = messages.findIndex((m) => m.from === node.name && !m.command && !m.tool)
  const parts = segments(messages)
  return (
    <>
      {parts.map(({ index: i, m, steps }, at) => {
        const key = m.key ?? i - earlier
        if (steps) {
          const live =
            steps.some((s) => s.result === 'running') || (working && at === parts.length - 1)
          return <Steps key={key} steps={steps} live={live} />
        }
        if (m.speed) {
          return (
            <div key={key} className="speed-card">
              <strong>Speed</strong>
              <span>{m.text}</span>
              <small>
                Kept the Director, selected and always on agents, and anyone working, waiting or
                with open work.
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
            <div key={key} className="carry">
              <span>{m.text}</span>
            </div>
          )
        }
        if (m.from === 'You') {
          return (
            <div className="user" key={key}>
              <Files files={m.files} />
              {m.text}
              <Copy text={m.text} />
            </div>
          )
        }
        return (
          <div key={key} className="pair">
            <div className="author" hidden={continues(parts, at)}>
              <span className="maker">
                <Logo name={node.agent} />
              </span>
              <strong>{m.from}</strong>
              <small>
                {m.at
                  ? new Date(m.at).toLocaleTimeString('en-US', {
                      hour: 'numeric',
                      minute: '2-digit'
                    })
                  : ''}
              </small>
            </div>
            <Answer text={m.text} partial={m.partial} />
            <Copy text={m.text} />
            {i === first && agents.length > 0 && (
              <div className="events">
                {agents.map((n) => (
                  <button key={n.id} onClick={() => pick(n.id)}>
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
      })}
    </>
  )
}
