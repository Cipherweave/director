import { product } from './channel'
import { Picker } from './Picker'
import { useEffect, useState } from 'react'
import { Connectors } from './Connectors'
import { Collapsible, CollapsibleTrigger, CollapsibleContent } from '@/components/ui/collapsible'
import { ArrowLeft, ChevronRight } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Switch } from '@/components/ui/switch'
import { SettingsSegmentedControl } from '@/components/settings/form-controls/SettingsSegmentedControl'
import { Textarea } from '@/components/ui/textarea'
import { FolderChoice } from '../../design/agent-map/Tabs'
import { roleFits } from '../shared/agent-map/roles'
import { defaults, type View } from './shared'
import { initial, type Preferences, type Preset } from './preferences'
import { command, send, report } from './client'
import { ModelList } from './Start'
import { Effort } from './Controls'
import { Logo } from './Conversation'
import license from '../../LICENSE?raw'

const sections = [
  'Accounts',
  'Defaults',
  'Agents',
  'Roles',
  'Connectors',
  'Appearance',
  'Terminal',
  'Notifications',
  'Limits and computer',
  'About'
]
function Accounts({ view }: { view: View }) {
  const [status, set] = useState<Record<string, string>>({})
  const [tick, check] = useState(0)
  useEffect(() => {
    let alive = true
    async function read() {
      set({})
      for (const agent of ['claude', 'codex'] as const) {
        const text = await command<string>({ action: 'account', agent }).catch(
          () => 'Status unavailable'
        )
        if (!alive) {
          return
        }
        set((old) => ({ ...old, [agent]: text }))
      }
    }
    void read()
    return () => {
      alive = false
    }
  }, [view.wsl, tick])
  return (
    <>
      {view.windows && (
        <label className="line">
          Use Ubuntu programs
          <Switch
            checked={!!view.wsl}
            onCheckedChange={(value) => send('mode', undefined, value ? 'ubuntu' : 'native')}
          />
        </label>
      )}
      {(['claude', 'codex'] as const).map((agent) => (
        <section key={agent}>
          <strong>
            <Logo name={agent} />
            {agent === 'claude' ? 'Claude' : 'OpenAI'}
          </strong>
          <p>
            {view.available.includes(agent)
              ? `Found in ${view.wsl ? 'Ubuntu' : view.windows ? 'Windows' : 'Linux'} · `
              : ''}
            {status[agent] ?? 'Checking…'}
          </p>
          <Collapsible>
            <CollapsibleTrigger className="sign-help">
              <ChevronRight size={14} />
              How to sign in
            </CollapsibleTrigger>
            <CollapsibleContent>
              Run <code>{agent === 'claude' ? 'claude auth login' : 'codex login'}</code> in your
              terminal.
            </CollapsibleContent>
          </Collapsible>
        </section>
      ))}
      <Button
        variant="outline"
        onClick={() =>
          void command({ action: 'accounts' })
            .then(() => check(tick + 1))
            .catch(report)
        }
      >
        Check again
      </Button>
    </>
  )
}
function Roles({ view }: { view: View }) {
  const [note, set] = useState(view.roles.director || view.roles.manager || defaults.director)
  const [off, toggle] = useState(!view.roles.director && !view.roles.manager)
  const valid = off || roleFits(note)
  function change(text: string, disabled = false) {
    set(text)
    toggle(disabled)
    const value = disabled ? '' : text
    if (roleFits(value)) {
      void command({ action: 'roles', roles: { director: value, manager: value } }).catch(report)
    }
  }
  return (
    <>
      <section>
        <label className="line">
          Add nothing
          <Switch aria-label="Add nothing" checked={off} onCheckedChange={(v) => change(note, v)} />
        </label>
        <label>
          Session note
          <Textarea disabled={off} value={note} onChange={(e) => change(e.target.value)} />
        </label>
        <p>
          {off || !note ? '0 tokens' : `About ${Math.ceil(note.length / 4)} tokens`} per new session
        </p>
      </section>
      {!valid && <p>Use up to 120 words per role to save changes.</p>}
      <Button variant="outline" onClick={() => change(defaults.director)}>
        Restore defaults
      </Button>
    </>
  )
}
export function SettingsPage({ view, close }: { view: View; close: () => void }) {
  const [page, select] = useState('Accounts')
  const [release, set] = useState('')
  const s = view.settings ?? initial
  function save(patch: Partial<Preferences>) {
    void command({ action: 'settings', settings: { ...s, ...patch } }).catch(report)
  }
  const toggle = (k: 'force' | 'done' | 'waiting', label: string) => (
    <label className="line">
      {label}
      <Switch aria-label={label} checked={s[k]} onCheckedChange={(v) => save({ [k]: v })} />
    </label>
  )
  const segment = (label: string, vals: string[], value: string, change: (v: string) => void) => (
    <div className="line">
      {label}
      <SettingsSegmentedControl
        ariaLabel={label}
        value={value}
        onChange={change}
        options={vals.map((v) => ({ value: v, label: v }))}
      />
    </div>
  )
  return (
    <div className="settings-page">
      <header>
        <Button variant="ghost" size="sm" onClick={close}>
          <ArrowLeft />
          Settings
        </Button>
      </header>
      <div className="settings-body">
        <nav>
          {sections.map((name) => (
            <button
              key={name}
              aria-current={page === name ? 'page' : undefined}
              onClick={() => select(name)}
            >
              {name}
            </button>
          ))}
        </nav>
        <article key={page}>
          <h2>{page}</h2>
          {page === 'Accounts' && <Accounts view={view} />}
          {page === 'Defaults' && (
            <>
              {(['director', 'manager', 'helper'] as const).map((k) => {
                const preset = s[k]
                const change = (v: Preset) => save({ [k]: { ...preset, ...v } })
                return (
                  <section key={k}>
                    <strong>
                      {k === 'director' ? 'New Director' : k === 'manager' ? 'Managers' : 'Helpers'}
                    </strong>
                    <div className="line">
                      <FolderChoice
                        folder={preset.folder ?? ''}
                        recent={view.recent}
                        choose={(v) =>
                          v ? change({ folder: v }) : send('chooseDefault', undefined, k)
                        }
                      />
                      <Button variant="ghost" size="sm" onClick={() => change({ folder: '' })}>
                        {k === 'director' ? 'Last folder' : 'Parent folder'}
                      </Button>
                    </div>
                    <div className="line">
                      <ModelList
                        view={view}
                        agent={preset.agent}
                        model={preset.model}
                        inherited={k === 'director' ? 'Last model' : 'Parent model'}
                        choose={(agent, model) => change({ agent, model })}
                      />
                      <Effort
                        agent={preset.agent}
                        model={preset.model}
                        value={preset.effort ?? ''}
                        set={(effort) => change({ effort })}
                      />
                    </div>
                  </section>
                )
              })}
              {toggle('force', 'Start anyway when the computer is full')}
            </>
          )}
          {page === 'Roles' && <Roles view={view} />}
          {page === 'Appearance' && (
            <>
              {segment('Theme', ['system', 'dark', 'light'], view.theme, (v) =>
                send('theme', undefined, v)
              )}
              {segment('Text size', ['Small', 'Normal', 'Large'], s.size, (size) => save({ size }))}
              {segment('Reduced motion', ['System', 'Always', 'Never'], s.motion, (motion) =>
                save({ motion })
              )}
            </>
          )}
          {page === 'Terminal' && (
            <>
              <label className="line">
                Shell for new tabs
                <Picker
                  label="Shell"
                  value={String(s.shell)}
                  choose={(v) => save({ shell: v })}
                  rows={(view.windows && !view.wsl
                    ? ['Default', 'PowerShell', 'Command Prompt']
                    : ['Default', 'bash', 'zsh', 'sh']
                  ).map((v) => ({ id: String(v), label: String(v) }))}
                />
              </label>
              <label className="line">
                Font size
                <Picker
                  label="Font size"
                  value={String(s.font)}
                  choose={(v) => save({ font: Number(v) })}
                  rows={[12, 14, 16, 18, 20].map((v) => ({ id: String(v), label: String(v) }))}
                />
              </label>
            </>
          )}
          {page === 'Notifications' && (
            <>
              {toggle('waiting', 'An agent is waiting for you')}
              {toggle('done', 'Everything is done')}
            </>
          )}
          {page === 'Limits and computer' && (
            <>
              <label className="line">
                Read limits
                <Picker
                  label="Read limits"
                  value={String(s.minutes)}
                  choose={(v) => save({ minutes: Number(v) })}
                  rows={[5, 10, 15, 30, 60].map((v) => ({
                    id: String(v),
                    label: `Every ${v} minutes`
                  }))}
                />
              </label>
              <p>
                All tabs share the same room. Director reserves 8% of memory or 1 GB, whichever is
                larger. Each new agent needs at least 1.25 GB or 125% of the largest agent’s memory.
                CPU, disk space and plan limits can lower the count.
              </p>
            </>
          )}
          {page === 'Agents' && (
            <section>
              <label className="line">
                Real terminal
                <Switch
                  aria-label="Real terminal"
                  checked={s.realTerminal !== false}
                  onCheckedChange={(realTerminal) => save({ realTerminal })}
                />
              </label>
              <p>
                New Directors, managers and helpers open the program’s own screen. Existing sessions
                keep their current mode.
              </p>
              <label className="line">
                Record signals
                <Switch
                  aria-label="Record signals"
                  checked={!!s.recordSignals}
                  onCheckedChange={(recordSignals) => save({ recordSignals })}
                />
              </label>
              <p>
                Save event names and readiness decisions in signals.log in the data folder. Messages
                and paths are excluded.
              </p>
              <label className="line">
                Claude context ring
                <Switch
                  aria-label="Claude context ring"
                  checked={!!s.claudeContext}
                  onCheckedChange={(claudeContext) => save({ claudeContext })}
                />
              </label>
              <p>
                Use the program’s status line to report context usage for new terminal sessions.
                This replaces any custom status line in those sessions.
              </p>
            </section>
          )}
          {page === 'Connectors' && (
            <>
              <p>Servers reported by agents in this Director</p>
              {view.board.nodes
                .filter((n) => !n.archived && !n.helper)
                .map((n) => (
                  <section key={n.id}>
                    <strong>{n.name}</strong>
                    <Connectors node={n} />
                  </section>
                ))}
            </>
          )}
          {page === 'About' && (
            <>
              <strong>
                {product} {view.version}
              </strong>
              <Collapsible>
                <CollapsibleTrigger className="sign-help">
                  <ChevronRight size={14} />
                  Built on Orca · Licence
                </CollapsibleTrigger>
                <CollapsibleContent>
                  <pre>{license}</pre>
                </CollapsibleContent>
              </Collapsible>
              <p>{view.dataPath}</p>
              <Button variant="outline" onClick={() => send('openData')}>
                Open folder
              </Button>
              <Button
                variant="outline"
                onClick={() => {
                  set('Checking…')
                  void command<string>({ action: 'about' }).then(set).catch(report)
                }}
              >
                Check for a new version
              </Button>
              <p>{release}</p>
            </>
          )}
        </article>
      </div>
    </div>
  )
}
