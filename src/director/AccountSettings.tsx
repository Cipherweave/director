import { useEffect, useState } from 'react'
import { ChevronRight } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Switch } from '@/components/ui/switch'
import { Collapsible, CollapsibleTrigger, CollapsibleContent } from '@/components/ui/collapsible'
import { command, report, send } from './client'
import type { View } from './shared'
import { Logo } from './Conversation'

export function AccountSettings({ view }: { view: View }) {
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
