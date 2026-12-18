import { Motion, Reply } from './Motion'
import { useState, useEffect, useRef, type ReactNode } from 'react'
import {
  ArrowLeft,
  ArrowUp,
  ChevronRight,
  CircleCheck,
  Check,
  X,
  CircleHelp,
  CirclePause,
  MessagesSquare,
  Network,
  RotateCw,
  Square
} from 'lucide-react'
import { Button } from '@/components/ui/button'
import { ClaudeIcon, OpenAIIcon } from '@/components/status-bar/accounts/provider-icons'
import { command, send, message } from './client'
import { modelLabel, type Program, type Chat, type View } from './shared'
export function Logo({ name }: { name: Program }) {
  return name === 'claude' ? <ClaudeIcon size={16} /> : <OpenAIIcon size={16} />
}
export function Conversation({
  view,
  now,
  node,
  draft,
  edit,
  back,
  pick,
  menu
}: {
  now: number
  view: View
  node?: Chat
  draft: string
  edit: (s: string) => void
  back: () => void
  pick: (id: string) => void
  menu: (label: ReactNode) => ReactNode
}) {
  const [error, fail] = useState('')
  const [continuing, resume] = useState('')
  useEffect(() => fail(''), [node?.id, draft])
  async function proceed(action: string) {
    resume(action)
    try {
      await command({ action, id: node?.id })
    } catch (e) {
      fail(message(e))
    } finally {
      resume('')
    }
  }
  const list = useRef<HTMLDivElement>(null)
  const last = useRef(node?.session)
  const tail = node?.messages.at(-1)?.text
  const swap = node?.swapped && last.current !== node.session
  useEffect(() => {
    last.current = node?.session
    const el = list.current
    if (el) {
      el.scrollTop = el.scrollHeight
    }
  }, [node?.id, node?.session, node?.messages.length, tail, node?.pending, view.plan?.ready])
  const plan = view.plan
  const locked = node?.helper || node?.removed || node?.closing
  const busy = node?.state === 'Working' || node?.question
  const icon = (
    <span className="maker">
      <Logo name={node?.agent ?? 'claude'} />
    </span>
  )
  const model = modelLabel(node?.model ?? '')
  const map = (
    <Button variant="ghost" size="sm" className="short" onClick={back}>
      <Network />
      Map
    </Button>
  )
  if (!node) {
    return (
      <header>
        {menu('Director')}
        <span className="spacer" />
        {map}
      </header>
    )
  }
  const children = view.board.nodes.filter(
    (n) => n.parent === node.id && !n.archived && !n.helper && !n.kept
  )
  const waiting = children.find((n) => n.question || n.state === 'Waiting for you')
  const parent = view.board.nodes.find((n) => n.id === node.parent)
  const working = node.state === 'Working' || node.line === 'Confirming handover'
  const current = node.line === 'Confirming handover' ? 'Reloading' : node.line || 'Thinking'
  const Status = node.question
    ? CircleHelp
    : ['Paused', 'Stopped', 'Failed'].includes(node.state)
      ? CirclePause
      : CircleCheck
  const first = node.messages.findIndex((m) => m.from === node.name && !m.command && !m.tool)
  const post = async () => {
    if (!draft.trim() || busy) {
      return
    }
    try {
      await command({ action: 'send', id: node.id, text: draft })
      edit('')
    } catch (error) {
      fail(message(error))
    }
  }
  return (
    <>
      <header>
        {menu(
          <span
            className="tabslot"
            key={node.session}
            data-swap={swap ? (parent ? 'slide' : 'magazine') : undefined}
          >
            <span className="am-new">
              {icon}
              {node.name}
            </span>
          </span>
        )}
        <span className="muted modelTitle">{model}</span>
        <span className="spacer" />
        {map}
        {!locked && (
          <Button
            variant="outline"
            size="sm"
            className="reload"
            aria-label={node.line === 'Confirming handover' ? 'Reloading' : 'Reload'}
            title="Reload"
            data-on={node.line === 'Confirming handover'}
            disabled={!!busy || working || node.state === 'Paused'}
            onClick={() => send('reload', node.id)}
          >
            <RotateCw />
            {node.line === 'Confirming handover' ? 'Reloading' : 'Reload'}
          </Button>
        )}
      </header>
      <div className="scroll messages" ref={list} key={node.id}>
        <article>
          {node.messages.map((m, i) => {
            if (m.tool) {
              const row =
                m.result === 'running' ? (
                  <Motion>{m.text}</Motion>
                ) : (
                  <span className="toolRow">
                    {m.result === 'failed' ? (
                      <X aria-label="Failed" />
                    ) : m.result === 'done' ? (
                      <Check aria-label="Finished" />
                    ) : null}
                    {m.text}
                  </span>
                )
              return m.command ? (
                <details key={i}>
                  <summary>{row}</summary>
                  <pre>{m.command}</pre>
                </details>
              ) : (
                <div key={i} className="savedTool">
                  {row}
                </div>
              )
            }
            if (m.from === 'Director app') {
              return (
                <div key={i} className="carry">
                  <span>{m.text}</span>
                </div>
              )
            }
            if (m.from === 'You') {
              return (
                <div className="user" key={i}>
                  {m.text}
                </div>
              )
            }
            const lead = m.text.match(/^\*\*([^*]+)\*\*/)
            return (
              <div key={i} className="pair">
                <div className="author">
                  {icon}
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
                <p>
                  {lead && <strong>{lead[1]}</strong>}
                  <Reply
                    text={m.text.slice(lead?.[0].length ?? 0)}
                    recent={!node.restored && now - (m.at ?? 0) < 1500}
                  />
                </p>
                {i === first && children.length > 0 && (
                  <div className="events">
                    {children.map((n) => (
                      <button key={n.id} onClick={() => pick(n.id)}>
                        <span className="maker">
                          <Logo name={n.agent} />
                        </span>
                        {n.name}
                        <span>{n.messages[0]?.text.slice(0, 54) ?? n.line}</span>
                        <ChevronRight />
                      </button>
                    ))}
                  </div>
                )}
              </div>
            )
          })}
          {working && !node.writing && (
            <div className="thinking">
              {icon}
              <Motion>{current}</Motion>
            </div>
          )}{' '}
          {waiting && (
            <Button
              className="question"
              variant="outline"
              size="sm"
              onClick={() => pick(waiting.id)}
            >
              <MessagesSquare />
              Open {waiting.name}
              <ChevronRight />
            </Button>
          )}
          {parent && (
            <Button variant="outline" size="sm" onClick={() => pick(parent.id)}>
              <ArrowLeft />
              {parent.name}
            </Button>
          )}
          {node.pending && (
            <div>
              <p>{node.pending}</p>
              <Button onClick={() => send('answer', node.id, 'yes')}>Allow once</Button>
              <Button variant="ghost" onClick={() => send('answer', node.id, 'no')}>
                Decline
              </Button>
            </div>
          )}
          {plan?.ready && !parent && (
            <div>
              <p>
                Release{' '}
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
            </div>
          )}
        </article>
      </div>
      {!locked && (
        <footer>
          <div className="summary" aria-live="polite">
            {working ? (
              <Motion>{current}</Motion>
            ) : (
              <>
                <span className={`status ${node.state.split(' ')[0]}`}>
                  <Status />
                  {node.state}
                </span>
                <span>{node.line}</span>
              </>
            )}
            {node.state === 'Paused' && (
              <Button size="sm" disabled={!!continuing} onClick={() => void proceed('continue')}>
                {continuing === 'continue' ? <Motion>Continuing</Motion> : 'Continue'}
              </Button>
            )}
            {!parent && view.board.nodes.some((n) => !n.archived && n.state === 'Paused') && (
              <Button
                size="sm"
                variant="outline"
                disabled={!!continuing}
                onClick={() => void proceed('continueAll')}
              >
                {continuing === 'continueAll' ? <Motion>Continuing</Motion> : 'Continue all'}
              </Button>
            )}
          </div>
          {error && <div role="alert">{error}</div>}
          <div className="composer">
            <textarea
              value={draft}
              onChange={(e) => edit(e.target.value)}
              placeholder={`Message ${node.name}`}
              aria-label={`Message ${node.name}`}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
                  e.preventDefault()
                  void post()
                }
              }}
            />
            <div className="bottom">
              {icon}
              {model}
              <span className="spacer" />
              {node.context != null && (
                <>
                  <span
                    className="meter"
                    style={{
                      background: `conic-gradient(var(--muted-foreground) ${node.context}%,var(--accent) 0)`
                    }}
                  />
                  {node.context}%
                </>
              )}
              <Button
                aria-label={busy ? 'Stop' : 'Send'}
                variant="composer-primary"
                size="icon-round"
                disabled={!busy && !draft.trim()}
                onClick={() => (busy ? send('stop', node.id) : void post())}
              >
                {busy ? <Square /> : <ArrowUp />}
              </Button>
            </div>
          </div>
        </footer>
      )}
    </>
  )
}
