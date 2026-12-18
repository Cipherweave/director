import { createRoot } from 'react-dom/client'
import { useEffect, useRef, useState } from 'react'
import { Sun, Moon, X, ChevronRight } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Start } from './Start'
import { TooltipProvider } from '@/components/ui/tooltip'
import { Logo, Conversation } from './Conversation'
import { Caption, Menu } from './Chrome'
import { Team } from '../../design/agent-map/Team'
import { usePanes } from './panes'
import { command, send, bridge } from './client'
import { Manager, Missing, Folder } from './Controls'
import { Strip } from './Strip'
import { mapBoard } from './board'
import type { View } from './shared'
import license from '../../LICENSE?raw'
import './base.css'
import 'director-drawing.css'
import '../../design/agent-map/stats.css'
import './style.css'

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
  const [chosen, choose] = useState(false)
  const [error, fail] = useState('')
  const [release, setRelease] = useState('')
  const [busy, wait] = useState(false)
  async function connect(ubuntu = false) {
    wait(true)
    fail('')
    try {
      await command({ action: 'connect', text: ubuntu ? 'ubuntu' : 'native' })
      choose(false)
    } catch (err) {
      fail(String(err))
    } finally {
      wait(false)
    }
  }
  const about = useRef<HTMLDialogElement>(null)
  useEffect(() => {
    const off = bridge.subscribe(show)
    void command<View>({ action: 'view' }).then((v) => {
      show(v)
      fail(v.error ?? '')
    })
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
  if (!view) {
    return null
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
        <div className="welcome">
          {!chosen ? (
            <>
              <h1>Connect your AI</h1>
              <p>Choose a program you’ve signed in to, or install one below.</p>
              {view.windows && (
                <label className="line">
                  <input
                    type="checkbox"
                    disabled={busy}
                    checked={!!view.wsl}
                    onChange={(e) => void connect(e.target.checked)}
                  />
                  Use the programs in WSL (Ubuntu)
                </label>
              )}

              {(['claude', 'codex'] as const).map((name) =>
                view.available.includes(name) ? (
                  <Button
                    className="account"
                    key={name}
                    variant="ghost"
                    disabled={busy}
                    onClick={() => {
                      localStorage.setItem('provider', name)
                      choose(true)
                    }}
                  >
                    <Logo name={name} />
                    {name === 'claude' ? 'Claude' : 'OpenAI'}
                    <small>{name === 'claude' ? 'Claude Code' : 'Codex'}</small>
                    <span className="grow" />
                    Found
                    <ChevronRight />
                  </Button>
                ) : (
                  <Missing view={view} agent={name} key={`${view.wsl}-${name}`} />
                )
              )}
              <Button
                className="mt-4"
                variant="outline"
                disabled={busy}
                onClick={() => void connect(view.wsl)}
              >
                {busy ? 'Checking…' : 'Check again'}
              </Button>
            </>
          ) : (
            <>
              <h1>Choose a folder</h1>
              <p>This is where your agents will work.</p>
              <Folder />
              <Button variant="ghost" onClick={() => choose(false)}>
                Back
              </Button>
            </>
          )}
        </div>
      )}
    </>
  )
}
createRoot(document.getElementById('root')!).render(
  <TooltipProvider>
    <App />
  </TooltipProvider>
)
