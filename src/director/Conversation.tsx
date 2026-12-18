import { useEffect, useRef } from 'react'
import { ArrowUp, RefreshCw } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Textarea } from '@/components/ui/textarea'
import { ClaudeIcon, OpenAIIcon } from '@/components/status-bar/accounts/provider-icons'
import { command, send } from './client'
import { modelLabel, type Program, type Chat, type View } from './shared'
export function Logo({ name }: { name: Program }) {
  return name === 'claude' ? <ClaudeIcon size={18} /> : <OpenAIIcon size={18} />
}
function Context({ node }: { node: Chat }) {
  if (node.context == null) {
    return null
  }
  return (
    <small className="capacity" title="Session context used">
      <svg width="15" height="15" viewBox="0 0 18 18" fill="none" strokeWidth="2">
        <circle cx="9" cy="9" r="7" stroke="var(--border)" />
        <circle
          cx="9"
          cy="9"
          r="7"
          stroke="currentColor"
          pathLength="100"
          strokeDasharray={`${node.context} 100`}
          transform="rotate(-90 9 9)"
        />
      </svg>
      {node.context}%
    </small>
  )
}
export function Conversation({
  view,
  node,
  draft,
  edit,
  back
}: {
  view: View
  node: Chat
  draft: string
  edit: (s: string) => void
  back: () => void
}) {
  const last = useRef({ id: node.id, session: node.session })
  useEffect(() => {
    if (node.swapped && last.current.id === node.id && last.current.session !== node.session) {
      document.querySelector('.chat .bar strong')?.classList.add(node.parent ? 'swap' : 'lead-swap')
    }
    last.current = { id: node.id, session: node.session }
  }, [node.id, node.session, node.swapped, node.parent])
  const list = useRef<HTMLDivElement>(null)
  useEffect(() => {
    const el = list.current
    if (el) {
      el.scrollTop = el.scrollHeight
    }
  }, [node.id, node.messages.length, node.pending, view.plan?.ready])
  const plan = view.plan
  const isSpeed = node.helper === 'Speed' || node.removed || node.closing
  const busy = node.state === 'Working' || node.question || node.line === 'Confirming handover'
  return (
    <>
      <header className="bar">
        <Button variant="ghost" className="back" onClick={back}>
          Map
        </Button>
        <strong key={node.session}>
          {!isSpeed && <Logo name={node.agent} />}
          {node.name}
        </strong>
        <small>{modelLabel(node.model)}</small>
        <span className="grow" />
        <Context key={node.id} node={node} />
        {!isSpeed && (
          <Button
            size="sm"
            variant="outline"
            disabled={busy}
            onClick={() => send('reload', node.id)}
          >
            <RefreshCw />
            Reload
          </Button>
        )}
      </header>
      <div className="messages" ref={list} role="log">
        {node.messages.map((m, i) => (
          <article data-self={m.from === 'You'} key={i}>
            {m.from !== 'You' && <strong>{m.from}</strong>}
            {m.command ? (
              <details>
                <summary>{m.text}</summary>
                <pre>{m.command}</pre>
              </details>
            ) : (
              <p>{m.text}</p>
            )}
          </article>
        ))}
        {node.pending && (
          <section>
            <p>{node.pending}</p>
            <Button onClick={() => send('answer', node.id, 'yes')}>Allow once</Button>
            <Button variant="ghost" onClick={() => send('answer', node.id, 'no')}>
              Decline
            </Button>
          </section>
        )}
        {!node.parent && plan?.ready && (
          <section>
            <p>
              Release finished sessions for{' '}
              {view.board.nodes
                .filter((n) => plan.eligible.includes(n.session!))
                .map((n) => n.name)
                .join(', ')}
              ? Their chats stay saved.
            </p>
            <Button onClick={() => send('approve')}>Approve</Button>
            <Button variant="ghost" onClick={() => send('cancel')}>
              Decline
            </Button>
          </section>
        )}
        {busy && <small role="status">{node.line}</small>}
      </div>
      {!isSpeed && (
        <form
          className="compose"
          onSubmit={async (e) => {
            e.preventDefault()
            if (draft.trim() && !busy) {
              try {
                await command({ action: 'send', id: node.id, text: draft })
                edit('')
              } catch (err) {
                window.dispatchEvent(new CustomEvent('failure', { detail: String(err) }))
              }
            }
          }}
        >
          <Textarea
            aria-label="Message"
            placeholder={`Message ${node.name}`}
            value={draft}
            onChange={(e) => edit(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
                e.preventDefault()
                e.currentTarget.form?.requestSubmit()
              }
            }}
          />
          {busy ? (
            <Button type="button" variant="ghost" size="sm" onClick={() => send('stop', node.id)}>
              Stop
            </Button>
          ) : (
            <Button type="submit" size="icon-sm" disabled={!draft.trim()} aria-label="Send">
              <ArrowUp />
            </Button>
          )}
        </form>
      )}
    </>
  )
}
