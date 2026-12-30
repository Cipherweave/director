import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { createRoot } from 'react-dom/client'
import Markdown from 'react-markdown'
import remarkGfm from 'remark-gfm'
import { itemCounts } from '../../shared/agent-map/layers'
import type { ItemMark } from '../../shared/agent-map/types'
import type { PhoneView } from '../phone-view'
import { keptKey, readAddress } from './keys'
import { phoneLine, type LineState } from './line'

type Line = ReturnType<typeof phoneLine>
const MARKS: Record<Exclude<ItemMark, 'done'>, string> & Record<string, string> = {
  working: 'Working',
  asks: 'Waiting for you',
  failed: 'Failed',
  paused: 'Paused',
  doing: 'In work',
  ready: 'Finished, being checked',
  update: 'Goes out with the next update',
  confirm: 'Installed, please confirm',
  started: 'Started',
  open: 'Not started'
}
const Dot = ({ mark }: { mark: string }) => <i className={`dot ${mark}`} aria-hidden="true" />
const device = () => {
  const agent = navigator.userAgent
  const phone = /iPhone|iPad/.exec(agent)?.[0] ?? (/Android/.test(agent) ? 'Android phone' : '')
  return phone || 'Phone browser'
}
const words = (error: unknown) => (error instanceof Error ? error.message : String(error))

function Team({ view, pick }: { view: PhoneView; pick: (id: string) => void }) {
  if (!view.team.length) {
    return <p className="empty">This Director has not started yet. Start it at the computer.</p>
  }
  return (
    <ul className="team">
      {view.team.map((n) => (
        <li key={n.id}>
          <button
            style={{ paddingLeft: 16 + Math.min(n.depth, 3) * 18 }}
            onClick={() => pick(n.id)}
          >
            <Dot mark={n.mark} />
            <span className="what">
              <b>{n.name}</b>
              <small>{n.line || MARKS[n.mark]}</small>
            </span>
            <small className="model">{n.model}</small>
          </button>
        </li>
      ))}
    </ul>
  )
}
/** A row is its sign and its name. A tap shows where it stands, a second one closes it. */
function List({ view }: { view: PhoneView }) {
  const [open, show] = useState('')
  const some = view.list.filter((a) => a.items.length || a.done)
  if (!some.length) {
    return <p className="empty">The checklist is empty.</p>
  }
  return some.map((area) => (
    <section key={area.id}>
      <h2>
        {area.name}
        <small>{itemCounts(area.items.map((c) => c.mark))}</small>
        {area.done > 0 && <small>{area.done} done</small>}
      </h2>
      <ul className="items">
        {area.items.map((c) => (
          <li key={c.id}>
            <button
              aria-label={`${c.text}. ${MARKS[c.mark]}`}
              aria-expanded={open === c.id}
              onClick={() => show(open === c.id ? '' : c.id)}
            >
              <Dot mark={c.mark} />
              <span className="what">
                {c.text}
                {open === c.id && (
                  <>
                    <small>{[MARKS[c.mark], c.reason].filter(Boolean).join(' · ')}</small>
                    {c.note && <small className="item-note">{c.note}</small>}
                  </>
                )}
              </span>
            </button>
          </li>
        ))}
      </ul>
    </section>
  ))
}
const plugins = [remarkGfm]
function Chat({
  view,
  id,
  line,
  state,
  draft,
  edit
}: {
  view: PhoneView
  id: string
  line: Line
  state: LineState
  draft: string
  edit: (text: string) => void
}) {
  const chat = view.chat?.id === id ? view.chat : undefined
  const list = useRef<HTMLDivElement>(null)
  const low = useRef(true)
  const [busy, wait] = useState(false)
  const [error, fail] = useState('')
  useLayoutEffect(() => {
    if (low.current && list.current) {
      list.current.scrollTop = list.current.scrollHeight
    }
  }, [chat])
  const post = async () => {
    wait(true)
    fail('')
    low.current = true
    try {
      await line.send(id, draft)
      edit('')
    } catch (e) {
      fail(words(e))
    } finally {
      wait(false)
    }
  }
  return (
    <>
      <div
        className="messages"
        ref={list}
        onScroll={(e) => {
          const t = e.currentTarget
          low.current = t.scrollHeight - t.scrollTop - t.clientHeight < 60
        }}
      >
        {!chat && <p className="empty">Opening…</p>}
        {chat && !chat.messages.length && <p className="empty">Nothing said yet.</p>}
        {chat?.messages.map((m) => (
          <div key={m.key} className={m.you ? 'you' : m.note ? 'note' : 'them'}>
            {m.you ? (
              m.text
            ) : (
              <Markdown
                remarkPlugins={plugins}
                skipHtml
                components={{
                  img: ({ alt }) => <span>{alt}</span>,
                  table: ({ children }) => (
                    <div className="wide">
                      <table>{children}</table>
                    </div>
                  ),
                  a: ({ href, children }) =>
                    /^https?:/i.test(href ?? '') ? (
                      <a href={href} target="_blank" rel="noreferrer noopener">
                        {children}
                      </a>
                    ) : (
                      <span>{children}</span>
                    )
                }}
              >
                {m.text}
              </Markdown>
            )}
            {!!m.files?.length && <small>{m.files.join(', ')}</small>}
            {m.waits && <small>Waiting to be read</small>}
          </div>
        ))}
        {chat?.working && <p className="working">Working…</p>}
        {chat?.asks && <p className="working">Waiting for an answer.</p>}
      </div>
      {error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
      {state.rights === 'full' ? (
        <form
          onSubmit={(e) => {
            e.preventDefault()
            void post()
          }}
        >
          <textarea
            aria-label="Message"
            placeholder="Message"
            rows={Math.min(5, draft.split('\n').length)}
            maxLength={60000}
            value={draft}
            onChange={(e) => edit(e.target.value)}
          />
          <button disabled={busy || !draft.trim() || state.state !== 'live'}>Send</button>
        </form>
      ) : (
        <p className="only">View only</p>
      )}
    </>
  )
}
function status(s: LineState) {
  switch (s.state) {
    case 'connecting':
      return 'Connecting…'
    case 'waiting':
      return 'Press Allow at the computer.'
    case 'lost':
      return 'Connection lost. Reconnecting…'
    case 'ended':
      return s.reason ?? 'The connection was closed.'
    default:
      return ''
  }
}
function App() {
  const [state, set] = useState<LineState>({ state: 'connecting', rights: 'view', name: '' })
  const [view, show] = useState<PhoneView>()
  const [tab, turn] = useState<'team' | 'list'>('team')
  const [open, pick] = useState<string>()
  const [drafts, write] = useState<Record<string, string>>({})
  const [line, join] = useState<Line>()
  useEffect(() => {
    const peer = readAddress(location.pathname, location.hash)
    if (!peer) {
      set((s) => ({ ...s, state: 'ended', reason: 'Scan the code on the computer again.' }))
      return
    }
    let made: Line | undefined
    let gone = false
    void keptKey().then((key) => {
      if (gone) {
        return
      }
      made = phoneLine(location.pathname, peer, key, device(), {
        changed: set,
        view: show,
        // The secret works once: it does not stay in the address bar or the history.
        spent: () => history.replaceState(null, '', `#${peer.fingerprint}`)
      })
      join(made)
    })
    const wake = () => document.visibilityState === 'visible' && made?.wake()
    document.addEventListener('visibilitychange', wake)
    window.addEventListener('online', wake)
    window.addEventListener('pageshow', wake)
    return () => {
      gone = true
      made?.close()
      document.removeEventListener('visibilitychange', wake)
      window.removeEventListener('online', wake)
      window.removeEventListener('pageshow', wake)
    }
  }, [])
  const choose = (id?: string) => {
    pick(id)
    line?.open(id)
  }
  const node = view?.team.find((n) => n.id === open)
  const said = status(state)
  if (!view || !line) {
    return (
      <main className="alone">
        <h1>Director</h1>
        <p role="status">{said || 'Opening…'}</p>
        {state.code && (
          <p>
            Code <b>{state.code}</b>
            <small>Type this code at the computer.</small>
          </p>
        )}
      </main>
    )
  }
  return (
    <main>
      <header>
        {node && (
          <button className="back" aria-label="Back" onClick={() => choose()}>
            ‹
          </button>
        )}
        <h1>{node?.name ?? 'Director'}</h1>
        <small>{state.name}</small>
      </header>
      {said && (
        <p className="banner" role="status">
          {said}
        </p>
      )}
      {node ? (
        <Chat
          key={node.id}
          view={view}
          id={node.id}
          line={line}
          state={state}
          draft={drafts[node.id] ?? ''}
          edit={(text) => write((all) => ({ ...all, [node.id]: text }))}
        />
      ) : (
        <>
          <div className="page">
            {tab === 'team' ? <Team view={view} pick={choose} /> : <List view={view} />}
          </div>
          <nav>
            {(['team', 'list'] as const).map((t) => (
              <button key={t} aria-current={tab === t} onClick={() => turn(t)}>
                {t === 'team' ? 'Team' : 'Checklist'}
              </button>
            ))}
          </nav>
        </>
      )}
    </main>
  )
}
createRoot(document.getElementById('root')!).render(<App />)
