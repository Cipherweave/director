import { createRoot } from 'react-dom/client'
import { useEffect, useRef, useState } from 'react'
import { ChevronRight, FolderOpen, X } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Textarea } from '@/components/ui/textarea'
import { Input } from '@/components/ui/input'
import { TooltipProvider } from '@/components/ui/tooltip'
import { Logo, Conversation } from './Conversation'
import { ResizeHandle } from '@/components/pane-resize/PaneSplitResizeHandle'
import { Team } from '@/components/agent-map/Team'
import { useSplit } from '@/components/agent-map/splits'
import { roleFits } from '../shared/agent-map/roles'
import { command, send, bridge } from './client'
import { Manager, Missing, Folder, Effort } from './Controls'
import { Strip } from './Strip'
import { defaults, modelLabel, type Program, type View } from './shared'
import license from '../../LICENSE?raw'
import './base.css'
import '@/components/agent-map/team.css'
import '@/components/agent-map/computer.css'
import './style.css'

function Mark() {
  return (
    <svg width="18" height="18" viewBox="0 0 20 20" aria-hidden="true">
      <path
        d="M4 2v11q0 4 5 4h6M4 5q0 4 5 4h6"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.6"
      />
      {[
        [4, 3],
        [15, 9],
        [15, 17]
      ].map(([cx, cy]) => (
        <circle key={cy} cx={cx} cy={cy} r="2.3" fill="currentColor" />
      ))}
    </svg>
  )
}
function Start({ view, submit }: { view: View; submit: () => void }) {
  const [goal, edit] = useState('')
  const [agent, pick] = useState<Program>(
    view.available.find((x) => x === localStorage.getItem('provider')) ?? view.available[0]
  )
  const [model, setModel] = useState(localStorage.getItem(`model.${agent}`) ?? '')
  const [effort, setEffort] = useState(localStorage.getItem('effort') ?? '')
  const [roles, change] = useState(view.roles)
  const [open, expand] = useState(false)
  const [busy, wait] = useState(false)
  const [error, fail] = useState('')
  const valid = Object.values(roles).every(roleFits)
  return (
    <form
      className="start"
      onSubmit={async (e) => {
        e.preventDefault()
        if (!agent || !valid || busy) {
          return
        }
        wait(true)
        try {
          await command({ action: 'roles', roles })
          await command({ action: 'start', agent, text: goal, model: model.trim(), effort })
          localStorage.setItem('effort', effort)
          localStorage.setItem('provider', agent)
          localStorage.setItem(`model.${agent}`, model)
          submit()
        } catch (err) {
          fail(String(err))
        } finally {
          wait(false)
        }
      }}
    >
      <div className="line">
        <strong>Start a Director</strong>
        <Button variant="ghost" type="button" size="sm" onClick={() => expand(!open)}>
          Roles
        </Button>
      </div>
      <Textarea
        aria-label="Goal"
        placeholder="What should we work on?"
        value={goal}
        onChange={(e) => edit(e.target.value)}
        required
        maxLength={8000}
      />
      <div className="line">
        {view.available.map((a) => (
          <Button
            type="button"
            key={a}
            variant={a === agent ? 'outline' : 'ghost'}
            aria-pressed={a === agent}
            onClick={() => {
              pick(a)
              setModel(localStorage.getItem(`model.${a}`) ?? '')
            }}
          >
            <Logo name={a} />
            {a === 'claude' ? 'Claude' : 'Codex'}
          </Button>
        ))}
        <Input
          aria-label="Model"
          value={model}
          onChange={(e) => setModel(e.target.value)}
          placeholder="Default model"
        />
      </div>
      <Effort value={effort} set={setEffort} />
      {open && (
        <>
          {(['director', 'manager'] as const).map((k) => (
            <label key={k}>
              {k === 'director' ? 'Director' : 'Manager'}
              <Textarea
                value={roles[k]}
                onChange={(e) => change({ ...roles, [k]: e.target.value })}
              />
            </label>
          ))}
          <Button variant="ghost" type="button" onClick={() => change(defaults)}>
            Restore roles
          </Button>
        </>
      )}
      {!valid && <p>Use up to 120 words per role.</p>}
      {error && <p role="alert">{error}</p>}
      <Button type="submit" disabled={!goal.trim() || !valid || busy || !agent}>
        {busy ? 'Starting…' : 'Start'}
      </Button>
    </form>
  )
}
function Workspace({ view }: { view: View }) {
  const [selected, select] = useState('')
  const [form, open] = useState(false)
  const [drafts, set] = useState<Record<string, string>>({})
  const [small, toggle] = useState(false)
  const chat = useSplit('chat')
  const board = view.board
  const director = board.nodes[0]
  const node = board.nodes.find((x) => x.id === selected && !x.removed && !x.closing) ?? director
  function pick(id: string) {
    select(id)
    send('select', id)
    toggle(true)
  }
  const prior = useRef(new Map<string, string | undefined>())
  useEffect(() => {
    for (const n of board.nodes) {
      if (n.swapped && prior.current.has(n.id) && prior.current.get(n.id) !== n.session) {
        const row = document.querySelector(`[data-agent="${CSS.escape(n.id)}"]`)
        row?.classList.add(n.parent ? 'swap' : 'lead-swap')
      }
      prior.current.set(n.id, n.session)
    }
  }, [board])
  const visible = {
    ...board,
    nodes: board.nodes.map((n) => ({
      ...n,
      agent: n.helper === 'Speed' ? 'local' : n.agent,
      model: modelLabel(n.model)
    }))
  }
  return (
    <main data-map-open="" data-chat={small}>
      <div data-app-page-column="" className="chat" style={{ flex: chat.ratio }}>
        {node ? (
          <Conversation
            view={view}
            node={node}
            back={() => toggle(false)}
            draft={drafts[node.id] ?? ''}
            edit={(s) => set({ ...drafts, [node.id]: s })}
          />
        ) : (
          <header className="bar">
            <Mark />
            Director
          </header>
        )}
      </div>
      <ResizeHandle direction="horizontal" gutter {...chat} />
      <aside className="agent-map-panel" style={{ flex: 1 - chat.ratio }}>
        <Team
          board={visible}
          remove={(id) => send('remove', id)}
          selected={node?.id}
          select={(n) => pick(n.id)}
          onTell={(_, text) =>
            set({ ...drafts, [director.id]: `${drafts[director.id] ?? ''}${text}\n` })
          }
          empty={
            form ? (
              <Start
                view={view}
                submit={() => {
                  open(false)
                  toggle(true)
                }}
              />
            ) : (
              <Button className="launch" onClick={() => open(true)}>
                Start a Director
              </Button>
            )
          }
          controls={
            director ? (
              <Manager view={view} pick={pick} />
            ) : form ? (
              <Button
                size="icon-sm"
                variant="ghost"
                aria-label="Cancel"
                onClick={() => open(false)}
              >
                <X />
              </Button>
            ) : null
          }
        />
        <Strip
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
      </aside>
    </main>
  )
}
function App() {
  const [view, show] = useState<View>()
  const [chosen, choose] = useState(false)
  const [error, fail] = useState('')
  const about = useRef<HTMLDialogElement>(null)
  useEffect(() => {
    const off = bridge.subscribe(show)
    void command<View>({ action: 'view' }).then(show)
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
      <header className="bar top">
        <Button
          variant="ghost"
          size="sm"
          aria-label="About Director"
          onClick={() => about.current?.showModal()}
        >
          <Mark />
          Director
        </Button>
        {view.folder && (
          <Button
            size="sm"
            variant="ghost"
            disabled={!!view.board.nodes.length}
            onClick={() => send('folder')}
          >
            <FolderOpen />
            {view.folder.split('/').at(-1)}
          </Button>
        )}
        <span className="grow" />
        {!!view.board.nodes.length && (
          <Button size="sm" variant="ghost" onClick={() => send('new')}>
            New run
          </Button>
        )}
        <Button
          size="sm"
          variant="ghost"
          onClick={() =>
            send(
              'theme',
              undefined,
              view.theme === 'light' ? 'dark' : view.theme === 'dark' ? 'system' : 'light'
            )
          }
        >
          Theme · {view.theme}
        </Button>
      </header>
      <dialog ref={about}>
        <strong>Director</strong>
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
        <Workspace view={view} key={view.board.run} />
      ) : (
        <div className="welcome">
          {!chosen ? (
            <>
              <h1>Connect your AI</h1>
              <p>Use the program and sign in from your terminal.</p>
              {(['claude', 'codex'] as const).map((name) => (
                <Button
                  className="account"
                  key={name}
                  variant="ghost"
                  disabled={!view.available.includes(name)}
                  onClick={() => {
                    localStorage.setItem('provider', name)
                    choose(true)
                  }}
                >
                  <Logo name={name} />
                  {name === 'claude' ? 'Claude' : 'OpenAI'}
                  <small>{name === 'claude' ? 'Claude Code' : 'Codex'}</small>
                  <span className="grow" />
                  {view.available.includes(name) ? 'Connect' : 'Not on PATH'}
                  <ChevronRight />
                </Button>
              ))}
              <Missing view={view} />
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
