import { createRoot } from 'react-dom/client'
import { useEffect, useState } from 'react'
import { Sun, Moon } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Shell } from './Shell'
import { Bar } from './Bar'
import { SettingsPage } from './Settings'
import { Settings } from 'lucide-react'
import { TooltipProvider } from '@/components/ui/tooltip'
import { Welcome } from './Welcome'
import { Opening } from './Motion'
import { Conversation } from './Conversation'

import { Caption } from './Caption'
import { Team } from '../../design/agent-map/Team'
import { useEntrances } from './entrances'
import { usePanes } from './panes'
import { command, send, bridge, message } from './client'
import { Manager } from './Controls'
import { Strip } from './Strip'
import { mapBoard } from './board'
import { missingReading, type View } from './shared'

import './base.css'
import 'director-drawing.css'
import '../../design/agent-map/stats.css'
import './style.css'
import './caption.css'
import './workspace.css'

function Workspace({ view, about }: { view: View; about: () => void }) {
  usePanes()
  useEntrances()
  const [now, tick] = useState(Date.now)
  useEffect(() => {
    const t = setInterval(() => tick(Date.now()), 1000)
    return () => clearInterval(t)
  }, [])
  const dark = document.documentElement.classList.contains('dark')
  const tabs = view.tabs ?? []
  const active = tabs.find((t) => t.id === view.active)
  const term = active?.terminal
  const [reason, capacity] = useState('Waiting for a memory reading before starting another agent.')
  useEffect(() => {
    const timer = setTimeout(
      () => capacity((reason) => (reason.startsWith('Waiting') ? missingReading : reason)),
      3000
    )
    return () => clearTimeout(timer)
  }, [])
  const [drafts, set] = useState<Record<string, string>>({})
  const [small, toggle] = useState(true)
  const board = view.board
  const director = board.nodes[0]
  const node =
    board.nodes.find((x) => x.id === view.selected && !x.removed && !x.closing) ?? director
  useEffect(() => {
    if (director?.completedTurn && director.model && !director.model.startsWith('<')) {
      localStorage.setItem(`model.${director.agent}`, director.model)
    }
  }, [director?.completedTurn, director?.model, director?.agent])
  function pick(id: string) {
    void command({ action: 'select', id, run: view.board.run }).catch(() => {})
    toggle(true)
  }
  const visible = mapBoard(board, now)
  return (
    <main className={small ? '' : 'mapOnly'}>
      <section className="chat">
        <Bar view={view} node={node} settings={about} back={() => toggle(false)} />
        {tabs
          .filter((t) => t.terminal)
          .map((t) => (
            <Shell
              key={t.id}
              tab={t}
              active={t === active}
              recent={view.recent ?? []}
              font={view.settings?.font ?? 14}
            />
          ))}
        {!term &&
          (node ? (
            <Conversation
              key={view.board.run}
              now={now}
              view={view}
              node={node}
              pick={pick}
              draft={node ? (drafts[node.id] ?? '') : ''}
              edit={(s) => set({ ...drafts, [node.id]: s })}
            />
          ) : (
            <div className="welcome-scroll">
              <Welcome key={view.board.run} view={view} />
            </div>
          ))}
        <button
          className="settings-gear"
          title="Settings (Ctrl+,)"
          aria-label="Settings"
          onClick={about}
        >
          <Settings />
        </button>
      </section>
      <aside>
        <Team
          terminal={term}
          board={visible}
          remove={(n) => send('remove', n.id)}
          selected={node?.id ?? ''}
          select={(n) => pick(n.id)}
          tell={(item) => {
            pick(director.id)
            set({ ...drafts, [director.id]: `${(drafts[director.id] ?? '') + item.text}\n` })
          }}
          controls={
            <>
              {director && !term ? (
                <Manager key={view.board.run} view={view} pick={pick} reason={reason} />
              ) : null}
              <Button variant="ghost" size="sm" className="short" onClick={() => toggle(true)}>
                Chat
              </Button>
              <Button
                variant="ghost"
                size="icon-sm"
                aria-label="Theme"
                onClick={() =>
                  send(
                    'theme',
                    undefined,
                    document.documentElement.classList.contains('dark') ? 'light' : 'dark'
                  )
                }
              >
                {dark ? <Sun /> : <Moon />}
              </Button>
            </>
          }
        >
          <Strip
            now={now}
            onCapacity={capacity}
            view={view}
            optimize={() => {
              if (!director) {
                toggle(true)
              } else {
                send('optimize')
              }
            }}
          />
        </Team>
      </aside>
    </main>
  )
}
function App() {
  const [view, show] = useState<View>()

  const [error, fail] = useState('')
  const opts = view?.settings
  const [settings, showSettings] = useState(false)
  useEffect(() => {
    function shortcut(e: KeyboardEvent) {
      if (e.ctrlKey && e.key === ',') {
        e.preventDefault()
        showSettings((x) => !x)
      } else if (e.key === 'Escape') {
        showSettings(false)
      }
    }
    window.addEventListener('keydown', shortcut, true)
    return () => window.removeEventListener('keydown', shortcut, true)
  }, [])
  useEffect(() => {
    const root = document.documentElement
    const media = matchMedia('(prefers-reduced-motion: reduce)')
    function sync() {
      root.dataset.reduced = String(
        opts?.motion === 'Always' || (opts?.motion !== 'Never' && media.matches)
      )
      root.dataset.size = opts?.size ?? 'Normal'
    }
    sync()
    media.addEventListener('change', sync)
    return () => media.removeEventListener('change', sync)
  }, [opts])
  useEffect(() => {
    const off = bridge.subscribe((v) => {
      show(v)
      fail('')
    })
    void command<View>({ action: 'view' })
      .then((v) => {
        show(v)
        if (v.folder && v.error) {
          fail(v.error)
        }
      })
      .catch((err) => fail(message(err)))
    const handle = (e: Event) => fail((e as CustomEvent).detail)
    window.addEventListener('failure', handle)
    return () => {
      off()
      window.removeEventListener('failure', handle)
    }
  }, [])
  useEffect(() => {
    const light = matchMedia('(prefers-color-scheme: light)')
    const sync = () =>
      document.documentElement.classList.toggle(
        'dark',
        view?.theme === 'dark' ||
          (view?.theme !== 'light' && (view?.unknownTheme || !light.matches))
      )
    sync()
    light.addEventListener('change', sync)
    return () => light.removeEventListener('change', sync)
  }, [view?.theme, view?.unknownTheme])
  useEffect(() => {
    if (!error) {
      return
    }
    const clear = () => fail('')
    const timer = setTimeout(clear, 6000)
    window.addEventListener('input', clear)
    return () => {
      clearTimeout(timer)
      window.removeEventListener('input', clear)
    }
  }, [error])
  if (!view) {
    return (
      <>
        <Caption />
        {error ? (
          <div className="welcome" role="alert">
            {error}
          </div>
        ) : (
          <Opening />
        )}
      </>
    )
  }
  return (
    <>
      <Caption />{' '}
      {error && (
        <button className="error" role="alert" onClick={() => fail('')}>
          {error} ×
        </button>
      )}
      <Workspace view={view} about={() => showSettings(true)} />
      {settings && <SettingsPage view={view} close={() => showSettings(false)} />}
    </>
  )
}
createRoot(document.getElementById('root')!).render(
  <TooltipProvider>
    <App />
  </TooltipProvider>
)
