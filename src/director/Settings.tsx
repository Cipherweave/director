import { product } from './channel'
import { Picker } from './Picker'
import { useState } from 'react'
import { Connectors } from './Connectors'
import { Collapsible, CollapsibleTrigger, CollapsibleContent } from '@/components/ui/collapsible'
import { ArrowLeft, ChevronRight } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Switch } from '@/components/ui/switch'
import { SettingsSegmentedControl } from '@/components/settings/form-controls/SettingsSegmentedControl'
import { FolderChoice } from '../../design/agent-map/Tabs'
import type { View } from './shared'
import { called } from '../shared/agent-map/names'
import { RoleSettings } from './RoleSettings'
import { folderFits, presetFolder, initial, type Preferences, type Preset } from './preferences'
import { command, send, report } from './client'
import { PanelText } from './PanelText'
import { AccountSettings } from './AccountSettings'
import { TeamSize } from './TeamSize'
import { useShown } from './useShown'
import { TrustSettings } from './Trust'
import { PresetModel } from './TeamModels'
import license from '../../LICENSE?raw'
import news from './whats-new.md?raw'

const sections = [
  'Accounts',
  'Defaults',
  'Agents',
  'Roles',
  'Connectors',
  'Sharing',
  'Appearance',
  'Terminal',
  'Notifications',
  'Limits and computer',
  'About'
]
export function SettingsPage({ view, close }: { view: View; close: () => void }) {
  useShown('settings', '')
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
          {page === 'Accounts' && (
            <>
              <AccountSettings view={view} />
              <label className="line">
                <span>
                  Automatic Codex review
                  <small>
                    OpenAI agents can start helpers for their assigned work. This choice controls
                    requests for extra permissions when you open or resume a chat.
                  </small>
                </span>
                <Switch
                  aria-label="Automatic Codex review"
                  checked={s.codexAutoReview === true}
                  onCheckedChange={(v) => save({ codexAutoReview: v })}
                />
              </label>
            </>
          )}
          {page === 'Defaults' && (
            <>
              {(['director', 'manager', 'helper'] as const).map((k) => {
                const preset = s[k]
                const folder = presetFolder(preset, view.windows, view.wsl)
                const field = view.wsl ? 'ubuntuFolder' : 'folder'
                const change = (v: Preset) => save({ [k]: { ...preset, ...v } })
                return (
                  <section key={k}>
                    <strong>
                      {k === 'director' ? 'New Director' : k === 'manager' ? 'Managers' : 'Helpers'}
                    </strong>
                    <div className="line">
                      <FolderChoice
                        folder={folder ?? ''}
                        recent={view.recent?.filter((f) => folderFits(f, view.windows, view.wsl))}
                        choose={(v) =>
                          v ? change({ [field]: v }) : send('chooseDefault', undefined, k)
                        }
                      />
                      <Button
                        variant="ghost"
                        size="sm"
                        disabled={!folder}
                        onClick={() => change({ [field]: '' })}
                      >
                        {k === 'director' ? 'Last folder' : 'Parent folder'}
                      </Button>
                    </div>
                    <PresetModel view={view} kind={k} preset={preset} change={change} />
                  </section>
                )
              })}
              {toggle('force', 'Start anyway when the computer is full')}
            </>
          )}
          {page === 'Sharing' && <TrustSettings view={view} relay={s.relay ?? ''} save={save} />}
          {page === 'Roles' && <RoleSettings view={view} />}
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
              <PanelText />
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
              <TeamSize s={s} />
              <p>
                An agent starts as soon as there is memory for it. The app measures what is free and
                what opening agents may still take. As much stays free as your other programs were
                seen to need at once, or the share you set.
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
                Directors, managers and helpers open the program’s own screen. Turning this off
                applies to new sessions.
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
                Claude’s status line reports context and limits for new terminal sessions. It is on
                by itself unless you have your own status line; switching this on replaces yours.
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
                    <strong>{called(n)}</strong>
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
              <Collapsible defaultOpen>
                <CollapsibleTrigger className="sign-help">
                  <ChevronRight size={14} />
                  What is new
                </CollapsibleTrigger>
                <CollapsibleContent>
                  <ul className="whats-new">
                    {news.match(/^- .+$/gm)?.map((line) => (
                      <li key={line}>{line.slice(2)}</li>
                    ))}
                  </ul>
                </CollapsibleContent>
              </Collapsible>
              <Collapsible>
                <CollapsibleTrigger className="sign-help">
                  <ChevronRight size={14} />
                  Licence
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
