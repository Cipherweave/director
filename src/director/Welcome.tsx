import { useEffect, useState } from 'react'
import { ChevronRight } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Switch } from '@/components/ui/switch'
import { Logo } from './Conversation'
import { Folder } from './Controls'
import { command, message } from './client'
import { Motion } from './Motion'
import type { Program, View } from './shared'
import { initial } from './preferences'
import { TeamModels } from './TeamModels'
import { useShown } from './useShown'

const full = { claude: 'Claude Code', codex: 'Codex' }
const short = { claude: 'Claude', codex: 'Codex' }

export function Welcome({ view }: { view: View }) {
  useShown('welcome', 'in-chat')
  const [choosing, choose] = useState(!!view.error)
  const [picked, pick] = useState<Program | undefined>(() => {
    const saved = localStorage.getItem('provider')
    return !view.preference?.agent && (saved === 'claude' || saved === 'codex') ? saved : undefined
  })
  const preferred = view.preference?.agent
  const agent =
    picked ??
    (preferred && view.available.includes(preferred) ? preferred : view.available[0]) ??
    'claude'
  const found = view.available.includes(agent)
  const [error, fail] = useState(view.error ?? '')
  const [busy, wait] = useState(false)
  // What the program itself says about its sign in, for the program and system it was asked for.
  const [account, read] = useState<{ key: string; status: string }>()
  const [attempt, retry] = useState(0)
  const key = `${agent} ${!!view.wsl}`
  const status = account?.key === key ? account.status : undefined
  const signedIn = status === 'Signed in'
  const unknown = !!status && status !== 'Signed out' && !signedIn

  async function connect(ubuntu = false) {
    wait(true)
    fail('')
    try {
      await command({ action: 'connect', text: ubuntu ? 'ubuntu' : 'native' })
    } catch (err) {
      fail(message(err))
      choose(true)
    } finally {
      wait(false)
    }
  }
  useEffect(() => {
    if (choosing || signedIn) {
      return
    }
    let live = true
    let asking = false
    // Again when the person comes back to this window: they may have finished it elsewhere.
    async function check() {
      if (asking) {
        return
      }
      asking = true
      try {
        if (found) {
          const status = await command<string>({ action: 'account', agent })
          if (live) {
            read({ key, status })
          }
        } else {
          await command({ action: 'connect', text: view.wsl ? 'ubuntu' : 'native' })
        }
      } catch {
        if (live && found) {
          read({ key, status: 'Sign in status unavailable' })
        }
      } finally {
        asking = false
      }
    }
    void check()
    window.addEventListener('focus', check)
    return () => {
      live = false
      window.removeEventListener('focus', check)
    }
  }, [agent, attempt, choosing, found, key, signedIn, view.wsl])

  async function setUp(step: 'install' | 'signIn') {
    wait(true)
    fail('')
    try {
      await command({ action: 'setup', agent, text: step })
    } catch (err) {
      fail(message(err))
    } finally {
      wait(false)
    }
  }
  const change = (
    <Button variant="ghost" onClick={() => choose(true)}>
      Change program
    </Button>
  )
  const alert = error && <div role="alert">{error}</div>
  if (choosing) {
    return (
      <div className="welcome">
        <h1>Connect your AI</h1>
        <p>Choose the program Director should work with.</p>
        {(view.ubuntu || view.wsl) && (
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
        {alert}
        {(['claude', 'codex'] as const).map((name) => (
          <Button
            className="account"
            key={name}
            variant="ghost"
            disabled={busy}
            onClick={() => {
              localStorage.setItem('provider', name)
              pick(name)
              fail('')
              choose(false)
            }}
          >
            <Logo name={name} />
            {name === 'claude' ? 'Claude' : 'OpenAI'}
            <small>{full[name]}</small>
            <span className="grow" />
            {view.available.includes(name) ? 'Found' : 'Not installed'}
            <ChevronRight />
          </Button>
        ))}
        {busy && <Motion>Checking programs</Motion>}
      </div>
    )
  }
  if (!found || (status && !signedIn)) {
    return (
      <div className="welcome" data-step={found ? 'sign-in' : 'install'}>
        <h1>
          {found
            ? unknown
              ? 'Check sign in'
              : `Sign in to ${short[agent]}`
            : `Install ${short[agent]}`}
        </h1>
        <p>
          {found
            ? unknown
              ? `Could not check ${short[agent]} sign in.`
              : `${full[agent]} is installed, but you’re not signed in yet.`
            : `Director works with ${full[agent]}, which isn’t on this computer yet.`}
        </p>
        {alert}
        <div className="step-buttons">
          <Button disabled={busy} onClick={() => void setUp(found ? 'signIn' : 'install')}>
            {found ? 'Sign in' : `Install ${full[agent]}`}
          </Button>
          {unknown && (
            <Button
              variant="outline"
              disabled={busy}
              onClick={() => {
                read(undefined)
                retry((value) => value + 1)
              }}
            >
              Retry
            </Button>
          )}
          {change}
        </div>
      </div>
    )
  }
  if (!signedIn) {
    return (
      <div className="welcome">
        <Motion>{`Checking ${short[agent]}`}</Motion>
      </div>
    )
  }
  if (
    [agent, view.settings?.manager.agent, view.settings?.helper.agent].includes('codex') &&
    view.settings?.codexAutoReview === undefined
  ) {
    async function chooseReview(codexAutoReview: boolean) {
      wait(true)
      fail('')
      try {
        await command({
          action: 'settings',
          settings: { ...(view.settings ?? initial), codexAutoReview }
        })
      } catch (err) {
        fail(message(err))
      } finally {
        wait(false)
      }
    }
    return (
      <div className="welcome">
        <h1>Who should review Codex requests?</h1>
        <p>
          Choosing OpenAI lets your agents start helpers and share their assigned work with them.
          Codex can review requests for extra permissions. You can change this in Settings.
        </p>
        {alert}
        <div className="step-buttons">
          <Button disabled={busy} onClick={() => void chooseReview(true)}>
            Let Codex review
          </Button>
          <Button variant="outline" disabled={busy} onClick={() => void chooseReview(false)}>
            Ask me
          </Button>
        </div>
      </div>
    )
  }
  return (
    <div className="welcome">
      <h1>Choose a folder</h1>
      <p>
        Choose where to open {short[agent]}
        {view.windows ? (view.wsl ? ' in Ubuntu' : ' in Windows') : ''}.
      </p>
      <TeamModels view={view} />
      <Folder agent={agent} preference={view.preference} />
      <div className="change">{change}</div>
    </div>
  )
}
