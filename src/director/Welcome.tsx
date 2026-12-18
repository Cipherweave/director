import { useState } from 'react'
import { ChevronRight } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Switch } from '@/components/ui/switch'
import { Logo } from './Conversation'
import { Missing, Folder } from './Controls'
import { command, message } from './client'
import { Motion } from './Motion'
import type { View } from './shared'
export function Welcome({ view }: { view: View }) {
  const [chosen, choose] = useState(!!view.available.length && !view.error)
  const [selected, select] = useState(
    view.preference && view.available.includes(view.preference.agent)
      ? view.preference.agent
      : view.available[0]
  )
  const [error, fail] = useState(view.error ?? '')
  const [busy, wait] = useState(false)
  async function connect(ubuntu = false) {
    wait(true)
    fail('')
    try {
      await command({ action: 'connect', text: ubuntu ? 'ubuntu' : 'native' })
      choose(false)
    } catch (err) {
      fail(message(err))
    } finally {
      wait(false)
    }
  }
  return (
    <div className="welcome">
      {!chosen ? (
        <>
          <h1>Connect your AI</h1>
          <p>Choose a program you’ve signed in to, or install one below.</p>
          {view.windows && (
            <label htmlFor="ubuntu" className="line account ubuntu">
              <span>
                Ubuntu (WSL)<small>Use Claude and Codex installed inside Ubuntu</small>
              </span>
              <Switch
                id="ubuntu"
                aria-label="Ubuntu (WSL)"
                checked={!!view.wsl}
                disabled={busy}
                onCheckedChange={(v) => void connect(v)}
              />
            </label>
          )}
          {error && <div role="alert">{error}</div>}{' '}
          {(['claude', 'codex'] as const).map((name) =>
            view.available.includes(name) ? (
              <Button
                className="account"
                key={name}
                variant="ghost"
                disabled={busy}
                onClick={() => {
                  localStorage.setItem('provider', name)
                  select(name)
                  fail('')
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
            {busy ? <Motion>Checking programs</Motion> : 'Check again'}
          </Button>
        </>
      ) : (
        <>
          <h1>Choose a folder</h1>
          <p>
            Choose where to open {selected === 'claude' ? 'Claude' : 'Codex'}
            {view.windows ? (view.wsl ? ' in Ubuntu' : ' in Windows') : ''}.
          </p>
          <Folder agent={selected} preference={view.preference} />
          <Button variant="ghost" onClick={() => choose(false)}>
            Change program
          </Button>
        </>
      )}
    </div>
  )
}
