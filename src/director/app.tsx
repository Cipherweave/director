import { createRoot } from 'react-dom/client'
import { useEffect, useState } from 'react'
import { copyWords } from './copied-text'
import { SettingsPage } from './Settings'
import { TooltipProvider } from '@/components/ui/tooltip'
import { Opening } from './Motion'
import { Caption } from './Caption'
import { command, bridge, message, send } from './client'
import type { View } from './shared'
import { Allow } from './Share'
import { Workspace } from './WorkspaceView'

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

function App() {
  const [view, show] = useState<View>()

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
    const off = bridge.subscribe(show)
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
  // Only then comes the next one (one-at-a-time.ts): a slow window never collects views.
  useEffect(() => {
    if (view) {
      send('drawn')
    }
  }, [view])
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
      <Workspace view={view} about={() => showSettings(true)} />
      <Allow view={view} />
      {settings && <SettingsPage view={view} close={() => showSettings(false)} />}
      {/* Last: the window takes what is drawn later as right, else the bar's drag area covers the buttons. */}
      <Caption />
    </>
  )
}
document.addEventListener('copy', copyWords)
createRoot(document.getElementById('root')!).render(
  <TooltipProvider>
    <App />
  </TooltipProvider>
)
