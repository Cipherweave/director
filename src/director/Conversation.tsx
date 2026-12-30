import { ChatLinks } from './ChatLinks'
import { shown } from './writer'
import { called, calledBy } from '../shared/agent-map/names'
import { Outgoing } from './Outgoing'
import { useChatScroll } from './useChatScroll'
import { useSubPage } from './useSubPage'
import { Attach, Files, uploads } from './Files'
import { Slash, commands, runSlash, submitCommand } from './Slash'
import { SessionOptions } from './Start'
import { Condition } from './Condition'
import { Queued } from './Steps'
import { WorkingSign } from './WorkingSign'
import { useState, useEffect, useRef, type ReactNode } from 'react'
import { ArrowDown, ArrowUp, Square } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { command, send, message, report } from './client'
import type { Chat, View } from './shared'
import { Logo, Messages } from './Messages'
export { Logo }
/** Files added to a message that is not sent yet: they stay when the view switches. */
const attached = new Map<string, File[]>()
/** Messages on their way: one that is refused comes back into the box. */
let sending = 0
/** Both are nowhere else: they hold the window (window-memory.ts). */
function markUnsent() {
  const files = [...attached.values()].some((some) => some.length)
  document.body.dataset.unsent = sending ? 'message' : files ? 'files' : ''
}
export type Edit = (next: string | ((now: string) => string)) => void

export function Conversation({
  view,
  node,
  draft,
  edit,
  pick,
  terminal,
  gear
}: {
  gear: ReactNode
  view: View
  node: Chat
  draft: string
  edit: Edit
  terminal: () => void
  pick: (id: string) => void
}) {
  const key = node.id
  const files = attached.get(key) ?? []
  const [, redraw] = useState(0)
  const update = (next: File[]) => {
    attached.set(key, next)
    markUnsent()
    redraw((n) => n + 1)
  }
  const box = useRef<HTMLTextAreaElement>(null)
  const typed = useRef(0)
  // Coming back to a half typed message goes on at its end.
  useEffect(() => box.current?.setSelectionRange(1e6, 1e6), [node.id])
  const [error, fail] = useState('')
  const [continuing, resume] = useState('')
  useEffect(() => fail(''), [node.id, draft])
  const hasDraft = !!draft
  useEffect(() => {
    void command({
      action: 'typing',
      id: node.id,
      run: view.board.run,
      text: hasDraft ? 'present' : 'empty'
    }).catch(report)
  }, [hasDraft, node.id, view.board.run])
  async function proceed(action: string) {
    resume(action)
    try {
      await command({ action, id: node.id })
    } catch (e) {
      fail(message(e))
    } finally {
      resume('')
    }
  }
  const parent = view.board.nodes.find((n) => n.id === node.parent)
  const sub = useSubPage(view.board.run, node, parent?.name ?? 'Director')
  const { list, earlier, away, toEnd } = useChatScroll(view.board.run, node, view.plan?.ready, sub)
  const mine = node.outgoing?.from === 'You'
  const locked = node.archived || node.helper || node.removed || node.closing
  const busy = node.state === 'Working' || node.question
  const children = view.board.nodes.filter(
    (n) => n.parent === node.id && !n.archived && !n.helper && !n.kept
  )
  const waiting = children.find((n) => n.question || n.state === 'Waiting for you')
  const working = node.state === 'Working' || node.line === 'Confirming handover'
  // Words of other agents, of the program and of the app to an agent never show (writer.ts).
  // A helper's page reads its own older parts: the history in front of it would show everything twice.
  const before = sub.messages ? [] : earlier.filter((m) => shown(m, node.name))
  const messages = [
    ...before,
    ...(sub.messages ?? node.messages).filter((m) => shown(m, node.name))
  ]
  // With something typed the round button sends it; Stop is there when the box is empty.
  const stops = busy && !draft.trim() && !files.length
  const slash = draft.trimStart().startsWith('/')
  function choose(key: string) {
    if (node.interactive && key !== '/') {
      if (node.screen) {
        void submitCommand(node.screen, key, terminal)
          .then(() => edit(''))
          .catch((e) => fail(message(e)))
      } else {
        terminal()
      }
      return
    }
    if (key !== '/' && !commands.includes(key)) {
      fail(`${key.split(/\s/)[0]} opens in Terminal. Find connectors in Settings → Connectors.`)
      return
    }
    edit('')
    if (key === '/help' || key === '/') {
      edit('/')
      return
    }
    runSlash(key)
  }
  const post = async () => {
    if (!draft.trim() && !files.length) {
      return
    }
    // A command opens its menu at the prompt; while it works it waits its turn like a message.
    if (slash && (!node.interactive || node.ready)) {
      if (files.length) {
        fail('Remove attachments before sending a command.')
        return
      }
      choose(draft.trim())
      return
    }
    toEnd()
    // The box is free at once: what is typed while this one is on its way is the next message.
    const [text, sent] = [draft, files]
    sending++
    update([])
    edit('')
    try {
      await command({
        action: 'send',
        files: await uploads(sent),
        run: view.board.run,
        id: node.id,
        text
      })
    } catch (error) {
      update([...sent, ...(attached.get(key) ?? [])])
      edit((now) => [text, now].filter(Boolean).join('\n'))
      fail(message(error))
    } finally {
      sending--
      markUnsent()
    }
  }
  return (
    <>
      <div className="scroll messages" data-box={!locked || undefined} ref={list} key={node.id}>
        <article>
          <Messages
            node={node}
            messages={messages}
            earlier={before.length}
            agents={children}
            by={calledBy(view.board.nodes, node)}
            working={working}
            pick={pick}
          />
          {mine && <Outgoing key={node.id} node={node} terminal={terminal} />}
          {locked && <WorkingSign node={node} working={working} />}
          <ChatLinks node={node} waiting={waiting} view={view} pick={pick} />
        </article>
      </div>
      {away && (
        <div className="to-end">
          <button
            type="button"
            aria-label={away === 'new' ? 'To the end, something new came' : 'To the end'}
            title="To the end"
            onClick={toEnd}
          >
            <ArrowDown />
            {away === 'new' && <i />}
          </button>
        </div>
      )}
      {!locked && (
        <footer>
          <div className="summary" aria-live="polite">
            <WorkingSign key={node.id} node={node} working={working && !node.coming} />
            <Condition
              node={node}
              quiet={working || (mine && !node.question && node.state !== 'Paused')}
              opening={continuing === 'continue'}
              open={() => void proceed('continue')}
            />
          </div>
          {error && <div role="alert">{error}</div>}
          {view.blocked && (
            <div className="capacity-warning">
              {view.blocked}
              <button
                onClick={() =>
                  void command({
                    action: 'warm',
                    force: true,
                    run: view.board.run
                  }).catch((e) => fail(message(e)))
                }
              >
                Start anyway
              </button>
            </div>
          )}
          <Queued
            key={node.id}
            node={node}
            give={(text) => {
              edit((now) => [text, now].filter(Boolean).join('\n'))
              box.current?.focus()
            }}
          />
          <div className="composer" onDragOver={(e) => e.preventDefault()}>
            <Files files={files} remove={(i) => update(files.filter((_, j) => i !== j))} />
            {slash && !error && (
              <Slash interactive={node.interactive} text={draft.trim()} choose={choose} />
            )}
            <textarea
              ref={box}
              autoFocus
              value={draft}
              onChange={(e) => {
                edit(e.target.value)
                // Nothing of the app goes in between while the person types.
                if (Date.now() - typed.current > 3000) {
                  typed.current = Date.now()
                  send('typing', node.id)
                }
              }}
              placeholder={`Message ${called(node)}`}
              aria-label={`Message ${called(node)}`}
              onKeyDown={(e) => {
                if (e.key === 'Escape' && slash) {
                  edit('')
                  return
                }
                if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
                  e.preventDefault()
                  void post()
                }
              }}
            />
            <div className="bottom">
              {gear}
              <SessionOptions view={view} node={node} />
              <Attach files={files} update={update} fail={fail} />
              <Button
                aria-label={stops ? 'Stop' : 'Send'}
                variant="composer-primary"
                size="icon-round"
                disabled={!stops && !draft.trim().replace(/^\/$/, '') && !files.length}
                onClick={() => (stops ? send('stop', node.id) : void post())}
              >
                {stops ? <Square /> : <ArrowUp />}
              </Button>
            </div>
          </div>
        </footer>
      )}
    </>
  )
}
