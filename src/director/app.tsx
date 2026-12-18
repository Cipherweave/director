import { createRoot } from 'react-dom/client'
import { useEffect, useRef, useState } from 'react'
import { Sun, Moon, X } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Start } from './Start'
import { TooltipProvider } from '@/components/ui/tooltip'
import { Welcome } from './Welcome'
import { Opening } from './Motion'
import { Conversation } from './Conversation'
import { Menu } from './Chrome'
import { Caption } from './Caption'
import { Team } from '../../design/agent-map/Team'
import { usePanes } from './panes'
import { command, send, bridge, message } from './client'
import { Manager } from './Controls'
import { Strip } from './Strip'
import { mapBoard } from './board'
import { missingReading, type View } from './shared'
import license from '../../LICENSE?raw'
import './base.css'
import 'director-drawing.css'
import '../../design/agent-map/stats.css'
import './style.css'
import './caption.css'

function Workspace({ view, about }: { view: View; about: () => void }) {
  usePanes()
  const [now, tick] = useState(Date.now)
  useEffect(() => {
    const t = setInterval(() => tick(Date.now()), 1000)
    return () => clearInterval(t)
  }, [])
  const dark = document.documentElement.classList.contains('dark')
  const [form, open] = useState(false)
  const [reason, capacity] = useState('Waiting for a memory reading before starting another agent.')
  useEffect(() => {
    const timer = setTimeout(
      () => capacity((reason) => (reason.startsWith('Waiting') ? missingReading : reason)),
      3000
    )
    return () => clearTimeout(timer)
  }, [])
  const [drafts, set] = useState<Record<string, string>>({})
  const [small, toggle] = useState(!!view.board.nodes.length)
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
    send('select', id)
    toggle(true)
  }
  const visible = mapBoard(board, now)
  return (
    <main className={small ? '' : 'mapOnly'}>
      <section className="chat">
        <Conversation
          now={now}
          view={view}
          node={node}
          pick={pick}
          menu={(child) => (
            <Menu view={view} about={about}>
              {child}
            </Menu>
          )}
          back={() => toggle(false)}
          draft={node ? (drafts[node.id] ?? '') : ''}
          edit={(s) => set({ ...drafts, [node.id]: s })}
        />
      </section>
      <aside>
        <Team
          board={visible}
          remove={(n) => send('remove', n.id)}
          selected={node?.id ?? ''}
          select={(n) => pick(n.id)}
          tell={(item) => {
            pick(director.id)
            set({ ...drafts, [director.id]: `${(drafts[director.id] ?? '') + item.text}\n` })
          }}
          empty={
            form ? (
              <Start
                reason={reason}
                view={view}
                submit={() => {
                  open(false)
                  toggle(true)
                }}
              />
            ) : (
              <Button title={reason || undefined} className="launch" onClick={() => open(true)}>
                Start a Director
              </Button>
            )
          }
          controls={
            <>
              {director ? (
                <Manager view={view} pick={pick} reason={reason} />
              ) : form ? (
                <Button
                  size="icon-sm"
                  variant="ghost"
                  aria-label="Cancel"
                  onClick={() => open(false)}
                >
                  <X />
                </Button>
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
                open(true)
              } else {
                pick(director.id)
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
  const [release, setRelease] = useState('')
  const about = useRef<HTMLDialogElement>(null)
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
      <dialog ref={about}>
        <strong>Director {view.version}</strong>
        <p aria-live="polite">{release}</p>
        <p>Built on Orca by Lovecast Inc.</p>
        <pre>{license}</pre>
        <Button onClick={() => about.current?.close()}>Close</Button>
      </dialog>
      {error && (
        <button className="error" role="alert" onClick={() => fail('')}>
          {error} ×
        </button>
      )}
      {view.folder ? (
        <Workspace
          about={() => {
            about.current?.showModal()
            setRelease('Checking releases…')
            void command<string>({ action: 'about' })
              .then(setRelease)
              .catch(() => setRelease('Could not check releases.'))
          }}
          view={view}
          key={view.board.run}
        />
      ) : (
        <Welcome view={view} />
      )}
    </>
  )
}
createRoot(document.getElementById('root')!).render(
  <TooltipProvider>
    <App />
  </TooltipProvider>
)
