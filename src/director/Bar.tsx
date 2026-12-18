import { useEffect, useState, useRef } from 'react'
import { RotateCw, Network } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Tabs, type Tab } from '../../design/agent-map/Tabs'
import type { View, Chat } from './shared'
import { ConnectorButton } from './Connectors'
import { Menu } from './Chrome'
import { command, report, send } from './client'
const noTabs: Tab[] = []
export function Bar({
  view,
  node,
  settings,
  showing,
  change,
  back
}: {
  view: View
  node?: Chat
  settings: () => void
  showing: boolean
  change: (v: boolean) => void
  back: () => void
}) {
  const [confirm, set] = useState<Tab>()
  const dialog = useRef<HTMLDialogElement>(null)
  const tabs = view.tabs ?? noTabs,
    active = view.active ?? view.board.run
  const terminal = tabs.find((t) => t.id === active)?.terminal
  const pick = (id: string) => send('pick', id)
  function close(id: string) {
    const t = tabs.find((x) => x.id === id)
    if (t?.count || t?.live) {
      set(t)
      dialog.current?.showModal()
    } else {
      send('closeTab', id)
    }
  }
  useEffect(() => {
    function shortcut(e: KeyboardEvent) {
      if (
        document.querySelector('.settings-page') ||
        !e.ctrlKey ||
        e.altKey ||
        document.querySelector('dialog[open]') ||
        !tabs.length
      ) {
        return
      }
      const index = tabs.findIndex((t) => t.id === active)
      const next =
        e.key === 'Tab'
          ? (index + (e.shiftKey ? -1 : 1) + tabs.length) % tabs.length
          : /^[1-9]$/.test(e.key)
            ? Number(e.key) - 1
            : -1
      if (tabs[next]) {
        e.preventDefault()
        pick(tabs[next].id)
      }
    }
    window.addEventListener('keydown', shortcut, true)
    return () => window.removeEventListener('keydown', shortcut, true)
  }, [tabs, active])
  return (
    <header>
      <Tabs
        tabs={tabs}
        active={active}
        pick={pick}
        close={close}
        move={(id, text) => send('move', id, text)}
        create={(term) => send(term ? 'newTerminal' : 'new')}
        menu={(child) => (
          <Menu view={view} about={settings}>
            {child}
          </Menu>
        )}
      />
      <span className="spacer" />
      {!terminal && node?.interactive && (
        <div className="screen-toggle">
          {['Terminal', 'Chat'].map((label, i) => (
            <button
              key={label}
              aria-pressed={showing === (i === 0)}
              onClick={() => change(i === 0)}
            >
              {label}
            </button>
          ))}
        </div>
      )}
      {terminal && view.paused && (
        <Button size="sm" variant="outline" onClick={() => send('continueAll')}>
          Continue all
        </Button>
      )}
      {!terminal && node && <ConnectorButton node={node} terminal={() => change(true)} />}
      <Button variant="ghost" size="sm" className="short" onClick={back}>
        <Network />
        Map
      </Button>
      {!terminal && node && !node.helper && !node.closing && (
        <Button
          variant="outline"
          size="sm"
          className="reload"
          aria-label="Reload"
          title={`Reload ${node.name}`}
          disabled={
            (node.interactive && !node.ready) ||
            node.state === 'Working' ||
            node.state === 'Paused' ||
            !!node.question ||
            node.line === 'Confirming handover'
          }
          onClick={() => send('reload', node.id)}
        >
          <RotateCw />
          {node.line === 'Confirming handover' ? 'Reloading' : 'Reload'}
        </Button>
      )}
      <dialog ref={dialog} className="confirm-tab">
        <strong>
          {confirm?.terminal
            ? 'Stop this terminal and close?'
            : `Stop its ${confirm?.count} agent${confirm?.count === 1 ? '' : 's'} and close?`}
        </strong>
        <div className="line">
          <Button variant="ghost" onClick={() => dialog.current?.close()}>
            Keep
          </Button>
          <Button
            onClick={() => {
              dialog.current?.close()
              void command({ action: 'closeTab', id: confirm?.id, force: true }).catch(report)
            }}
          >
            Close
          </Button>
        </div>
      </dialog>
    </header>
  )
}
