import { useEffect, useState } from 'react'
import { ChevronRight } from 'lucide-react'
import { Collapsible, CollapsibleTrigger, CollapsibleContent } from '@/components/ui/collapsible'
import { Button } from '@/components/ui/button'
import { Switch } from '@/components/ui/switch'
import { Textarea } from '@/components/ui/textarea'
import { roleFits } from '../shared/agent-map/roles'
import { defaults, type View } from './shared'
import { command, send, report } from './client'
import { Logo } from './Conversation'

export function Accounts({ view }: { view: View }) {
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
      {(view.ubuntu || view.wsl) && (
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
              ? `Found in ${view.wsl ? 'Ubuntu' : view.windows ? 'Windows' : view.mac ? 'Mac' : 'Linux'} · `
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
export function Roles({ view }: { view: View }) {
  const [note, set] = useState(view.roles.director || view.roles.manager || defaults.director)
  const [off, toggle] = useState(!view.roles.director && !view.roles.manager)
  const valid = off || roleFits(note)
  function change(text: string, disabled = false) {
    set(text)
    toggle(disabled)
    const value = disabled ? '' : text
    if (roleFits(value)) {
      void command({
        action: 'roles',
        roles: { director: value, manager: value, helper: value }
      }).catch(report)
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
      {!valid && <p>Use up to 200 words per role to save changes.</p>}
      <Button
        variant="outline"
        disabled={!off && note === defaults.director}
        onClick={() => change(defaults.director)}
      >
        Restore defaults
      </Button>
    </>
  )
}
