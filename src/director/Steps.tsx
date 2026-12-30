import { useState } from 'react'
import { Check, ChevronRight, X } from 'lucide-react'
import type { Chat } from './shared'
import { command } from './client'
import { duration } from '../shared/agent-map/layers'

type Message = Chat['messages'][number]

/** Messages in order, with each run of consecutive steps as one group. */
export function segments(messages: Message[]) {
  const out: { index: number; m: Message; steps?: Message[] }[] = []
  messages.forEach((m, index) => {
    const last = out.at(-1)
    if (m.tool && last?.steps) {
      last.steps.push(m)
    } else {
      out.push({ index, m, steps: m.tool ? [m] : undefined })
    }
  })
  return out
}

/** An agent message that goes on from its last one with only steps between: one header per turn. */
export function continues(parts: ReturnType<typeof segments>, at: number) {
  for (let j = at - 1; j >= 0; j--) {
    const before = parts[j]
    if (!before.steps) {
      return before.m.from === parts[at].m.from && !before.m.speed
    }
  }
  return false
}

function Step({ m }: { m: Message }) {
  const mark =
    m.result === 'running' ? (
      <i className="step-dot" aria-label="Running" role="img" />
    ) : m.result === 'failed' ? (
      <X className="failed" aria-label="Failed" />
    ) : (
      <Check aria-label="Finished" />
    )
  const row = (
    <span className="step-row">
      {mark}
      <span className="step-title">{m.text}</span>
    </span>
  )
  if (!m.command && !m.output) {
    return <div className="step">{row}</div>
  }
  return (
    <details className="step">
      <summary>
        {row}
        <ChevronRight className="step-open" aria-hidden="true" />
      </summary>
      <div className="step-body">
        {m.command && <pre className="step-command">{m.command}</pre>}
        {m.output && <pre className="step-output">{m.output}</pre>}
      </div>
    </details>
  )
}

/**
 * Steps in a row of one height, from the first to the last: one step as itself, more as
 * "Edit footer.css · 5 steps" while it works and "5 steps · 42s" after. So none of them moves the text.
 */
export function Steps({ steps, live }: { steps: Message[]; live: boolean }) {
  const [open, toggle] = useState(false)
  if (steps.length === 1) {
    return (
      <div className="steps single">
        <Step m={steps[0]} />
      </div>
    )
  }
  const first = steps[0].at
  const end = Math.max(...steps.map((s) => s.ended ?? s.at ?? 0))
  const time = first && end >= first ? ` · ${duration(end - first)}` : ''
  const count = `${steps.length} steps`
  return (
    <div className="steps" data-open={open || undefined}>
      <button className="steps-head" aria-expanded={open} onClick={() => toggle(!open)}>
        <ChevronRight aria-hidden="true" />
        {live ? (
          <>
            <span className="step-title">{steps.at(-1)!.text}</span>
            <span className="steps-count">· {count}</span>
          </>
        ) : (
          <span>
            {count}
            {time}
          </span>
        )}
      </button>
      {open && steps.map((m, i) => <Step key={i} m={m} />)}
    </div>
  )
}

type Waits = NonNullable<Chat['queued']>[number]
/** Left from before the app or the program ended: only this button sends it. */
function Stayed({ q, send }: { q: Waits; send: () => void }) {
  return (
    <>
      <span className="queued-text">
        <small>{q.stays === 'unsure' ? 'May not have arrived' : 'Not sent'}</small>
        <span>{q.text.trim() || q.files?.map((f) => f.name).join(', ')}</span>
      </span>
      <button type="button" className="queued-send" onClick={send}>
        Send
      </button>
    </>
  )
}

/** Messages that wait for the session: each can still be changed or taken back. */
export function Queued({ node, give }: { node: Chat; give: (text: string) => void }) {
  const [editing, edit] = useState<{ at: number; text: string }>()
  // Only his own, and what stayed from before: that one nobody else would see.
  const list = (node.queued ?? []).filter((q) => q.from === 'You' || q.stays)
  const facts = (node.queued ?? []).filter((q) => q.fact)
  if (!list.length && !facts.length && !editing) {
    return null
  }
  const hold = (at: number, yes: boolean) =>
    void command({
      action: 'holdQueue',
      id: node.id,
      name: String(at),
      text: yes ? 'yes' : ''
    }).catch(() => {})
  const gone = editing && !list.some((q) => q.at === editing.at)
  async function save(at: number, text: string) {
    edit(undefined)
    if (!text.trim()) {
      hold(at, false)
      return
    }
    await put(at, text)
  }
  async function put(at: number, text: string) {
    const done = await command<{ kept: boolean }>({
      action: 'requeue',
      id: node.id,
      name: String(at),
      text
    }).catch(() => undefined)
    // The agent took the old words meanwhile: the new ones go back into the box, not away.
    if (!done?.kept) {
      give(text)
    }
  }
  const field = editing && (
    <textarea
      className="queued-edit"
      aria-label="Waiting message"
      autoFocus
      rows={Math.min(6, editing.text.split('\n').length)}
      value={editing.text}
      onFocus={(e) => e.currentTarget.setSelectionRange(1e6, 1e6)}
      onChange={(e) => edit({ ...editing, text: e.target.value })}
      onBlur={() => void save(editing.at, editing.text)}
      onKeyDown={(e) => {
        if (e.key === 'Escape') {
          edit(undefined)
          hold(editing.at, false)
        } else if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
          e.preventDefault()
          void save(editing.at, editing.text)
        }
      }}
    />
  )
  return (
    <div className="queued">
      {facts.map((q) => (
        <div key={q.at} className="queued-row">
          <span className="queued-text">
            <small>{q.from} · waits to be sent</small>
            <span>{q.text}</span>
          </span>
        </div>
      ))}
      {list.map((q) => (
        <div key={q.at} className="queued-row">
          {editing?.at === q.at ? (
            field
          ) : q.stays ? (
            <Stayed q={q} send={() => void put(q.at, q.text)} />
          ) : (
            <button
              type="button"
              className="queued-text"
              title="Edit"
              onClick={() => {
                hold(q.at, true)
                edit({ at: q.at, text: q.text })
              }}
            >
              <small>
                {node.question
                  ? 'Waits: the agent asks you something'
                  : node.covered
                    ? 'Waits: something else is open in Terminal'
                    : 'Waiting'}
              </small>
              <span>{q.text.trim() || q.files?.map((f) => f.name).join(', ')}</span>
            </button>
          )}
          {editing?.at !== q.at && (
            <button
              type="button"
              className="queued-drop"
              aria-label="Take back"
              title="Take back"
              onClick={() => {
                void command({ action: 'unqueue', id: node.id, text: String(q.at) })
                if (q.text.trim()) {
                  give(q.text)
                }
              }}
            >
              <X size={14} />
            </button>
          )}
        </div>
      ))}
      {gone && <div className="queued-row">{field}</div>}
    </div>
  )
}
