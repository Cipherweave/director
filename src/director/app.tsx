import { createRoot } from 'react-dom/client'
import { useEffect, useState } from 'react'
import { copyWords } from './copied-text'
import { letGoOfMarks } from './chat-parts'
import { SettingsPage } from './Settings'
import { TooltipProvider } from '@/components/ui/tooltip'
import { Opening } from './Motion'
import { Caption } from './Caption'
import { command, bridge, message, report } from './client'
import type { View } from './shared'
import { Allow } from './Share'
import { RemoteGuard } from './RemoteGuard'
import { Visitors } from './Trust'
import { Workspace } from './WorkspaceView'
import { windowState } from './window-changes'
import { useShown } from './useShown'

import { held } from './mac-keys'
import './base.css'
import 'director-drawing.css'
import '../../design/agent-map/stats.css'
import './style.css'
import './caption.css'
import './caption-mac.css'
import './workspace.css'
import './workspace-surface.css'
import './surface.css'
import './surface-controls.css'
import './steps.css'
import './working.css'
import './agents.css'
import './remote.css'
import './panel-size.css'

// Send only fixed event kinds across the bridge.
window.addEventListener('error', () => bridge.fault('window error'))
window.addEventListener('unhandledrejection', () => bridge.fault('window rejection'))

const ask = () => command<Pick<View, 'folder' | 'error'>>({ action: 'view', after: 0 })
function App() {
  const [view, show] = useState<View>()
  const [updates] = useState(() => windowState(show, ask))

  const [error, fail] = useState('')
  const opts = view?.settings
  const [settings, showSettings] = useState(false)
  useEffect(() => {
    function shortcut(e: KeyboardEvent) {
      if (held(e) && e.key === ',') {
        e.preventDefault()
        showSettings((x) => !x)
      } else if (
        e.key === 'Escape' &&
        !e.defaultPrevented &&
        !document.querySelector('[data-radix-popper-content-wrapper]')
      ) {
        showSettings(false)
      }
    }
    const navigate = (e: KeyboardEvent) => {
      if (!['ArrowDown', 'ArrowUp'].includes(e.key)) {
        return
      }
      const menu = (e.target as HTMLElement)?.closest?.('.director-menu')
      if (!menu) {
        return
      }
      const items = Array.from(menu.querySelectorAll<HTMLButtonElement>('button:not(:disabled)'))
      if (items.length) {
        e.preventDefault()
        const i = items.indexOf(e.target as HTMLButtonElement)
        items[
          e.key === 'ArrowDown' ? (i + 1) % items.length : i <= 0 ? items.length - 1 : i - 1
        ].focus()
      }
    }
    window.addEventListener('keydown', navigate)
    window.addEventListener('keydown', shortcut, true)
    return () => {
      window.removeEventListener('keydown', navigate)
      window.removeEventListener('keydown', shortcut, true)
    }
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
    // An update never takes a message away: while agents work they come all the time.
    const off = bridge.subscribe(updates.take)
    void ask()
      .then((v) => {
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
  }, [updates])
  // Only then comes the next one (one-at-a-time.ts): a slow window never collects views.
  useEffect(() => {
    if (view) {
      void command({ action: 'drawn', after: updates.have() }).catch(report)
    }
  }, [view, updates])
  // Nothing new for ten seconds: it says so, and gets the whole view if one was lost on the way.
  useEffect(() => {
    let last = -1
    const timer = setInterval(() => {
      const have = updates.have()
      if (have === last) {
        void command({ action: 'drawn', after: have, force: true }).catch(() => undefined)
      }
      last = have
    }, 10000)
    return () => clearInterval(timer)
  }, [updates])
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
  useShown('welcome', view ? undefined : '')
  if (!view) {
    return (
      <>
        {error ? (
          <div className="welcome" role="alert">
            {error}
          </div>
        ) : (
          <Opening />
        )}
        <Caption />
      </>
    )
  }
  return (
    <>
      {error && (
        <button className="error" role="alert" onClick={() => fail('')}>
          {error} ×
        </button>
      )}
      <RemoteGuard view={view}>
        <Workspace view={view} about={() => showSettings(true)} />
        <Allow view={view} />
        <Visitors view={view} />
        {settings && <SettingsPage view={view} close={() => showSettings(false)} />}
      </RemoteGuard>
      {/* Last: the window takes what is drawn later as right, else the bar's drag area covers the buttons. */}
      <Caption />
    </>
  )
}
document.addEventListener('copy', copyWords)
document.addEventListener('selectionchange', letGoOfMarks)
createRoot(document.getElementById('root')!).render(
  <TooltipProvider>
    <App />
  </TooltipProvider>
)
