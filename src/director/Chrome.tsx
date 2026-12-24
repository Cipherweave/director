import { useState, type ReactNode } from 'react'
import { Popover, PopoverTrigger, PopoverContent } from '@/components/ui/popover'
import { Check, ChevronRight } from 'lucide-react'
import { command, send, report } from './client'
import type { View } from './shared'
import type { runs } from './runs'

export function Menu({
  view,
  about,
  share,
  children
}: {
  view: View
  about: () => void
  share: () => void
  children: ReactNode
}) {
  const [theme, expand] = useState(false)
  const [session, setSession] = useState('')
  // A remote tab shows another computer's Director: its folder and sessions are not here.
  const path = view.remote ? '' : view.folder
  const [open, toggle] = useState(false)
  const [history, set] = useState<Awaited<ReturnType<typeof runs>>>([])
  return (
    <Popover
      open={open}
      onOpenChange={(v) => {
        toggle(v)
        expand(false)
        if (v) {
          void command<Awaited<ReturnType<typeof runs>>>({ action: 'runs' }).then(set).catch(report)
        }
      }}
    >
      <PopoverTrigger asChild>
        <button className="more-tabs" aria-label="Run menu">
          {children}
        </button>
      </PopoverTrigger>
      <PopoverContent
        align="start"
        collisionPadding={12}
        className="director-menu runs scrollbar-sleek"
        onClick={() => toggle(false)}
      >
        <small>Folder</small>
        {path && (
          <button title={path} onClick={() => send('openFolder')}>
            <span>{path.length > 38 ? `${path.slice(0, 14)}…${path.slice(-21)}` : path}</span>
          </button>
        )}
        {!view.board.nodes.length && !view.remote && (
          <>
            <button onClick={() => send('folder')}>Choose folder</button>
            <button onClick={() => send('connect')}>Check for programs again</button>
          </>
        )}
        {view.share && !view.remote && !view.terminal && (
          <button onClick={share}>
            Share this Director
            {view.share.on && <small>On</small>}
          </button>
        )}
        <hr />
        <button onClick={about}>Settings</button>
        <button
          aria-expanded={theme}
          onClick={(e) => {
            e.stopPropagation()
            expand(!theme)
          }}
        >
          Theme
          <ChevronRight size={16} />
        </button>
        {theme &&
          ['System', 'Light', 'Dark'].map((x) => (
            <button key={x} onClick={() => send('theme', undefined, x.toLowerCase())}>
              {x}
              {(view.theme || 'system') === x.toLowerCase() && <Check size={16} />}
            </button>
          ))}
        <hr />
        {path && view.available.includes('claude') && (
          <form
            onClick={(e) => e.stopPropagation()}
            onSubmit={(e) => {
              e.preventDefault()
              void command({ action: 'resumeClaude', text: session.trim() })
                .then(() => {
                  toggle(false)
                  setSession('')
                })
                .catch(report)
            }}
          >
            <small>Continue Claude in this folder</small>
            <input
              aria-label="Claude session ID"
              placeholder="Session ID"
              value={session}
              onChange={(e) => setSession(e.target.value)}
            />
            <button disabled={!session.trim()}>Open session</button>
          </form>
        )}
        <small>Recently closed</small>
        {!history.length && <small>No closed tabs</small>}
        {history.slice(0, 5).map((row) => (
          <button key={row.id} title={row.name} onClick={() => send('openRun', undefined, row.id)}>
            <span>{row.name}</span>
            <small>
              {row.count} agent{row.count !== 1 ? 's' : ''} ·{' '}
              {new Date(row.date).toLocaleDateString('en-US', { month: 'short', day: 'numeric' })}
              {row.legacy ? ' · Choose folder' : ''}
            </small>
          </button>
        ))}
      </PopoverContent>
    </Popover>
  )
}
