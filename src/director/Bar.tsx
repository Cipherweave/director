import { held } from './mac-keys'
import { useEffect, useState, useRef } from 'react'
import { RotateCw, Network } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Tabs, type Tab } from '../../design/agent-map/Tabs'
import type { View, Chat } from './shared'
import { called } from '../shared/agent-map/names'
import { ConnectorButton } from './Connectors'
import { Menu } from './Chrome'
import { command, report, send } from './client'
import { Spinner } from '../../design/agent-map/Spinner'
import { againText, holding, holdingText, holds } from './reload-wait'
import { SharePanel } from './Share'
import { GuestMark } from './Trust'
import { Connect, RemoteMark } from './Remote'
import { PanelSize } from './PanelSize'
import { AgentTitle } from './AgentTitle'
const noTabs: Tab[] = []
export function Bar({
  view,
  node,
  settings,
  showing,
  change,
  back,
  open
}: {
  view: View
  node?: Chat
  settings: () => void
  showing: boolean
  change: (v: boolean) => void
  back: () => void
  open: (id: string) => void
}) {
  const [confirm, set] = useState<Tab>()
  const dialog = useRef<HTMLDialogElement>(null)
  // Reload with helpers still working: wait for them (the default) or, after a second yes, stop them.
  const reloadAsk = useRef<HTMLDialogElement>(null)
  const [sure, setSure] = useState(false)
  const [panel, show] = useState<'share' | 'connect'>()
  const holdup = node && holding(view.board.nodes, node)
  const waits = !!holdup && holds(holdup)
  const one = !holdup || holdup.helpers.length + (holdup.step ? 1 : 0) === 1
  const waitingFor =
    (node && againText(node)) ??
    (holdup && waits && node?.reloadWhenFree !== 'now'
      ? `${holdingText(holdup)}. ${node && called(node)} reloads when that is over`
      : `Still working: ${node && called(node)} reloads when this turn ends`)
  // A reload that could not happen is said out loud, whichever view is open.
  const failed = node?.reloadError
  useEffect(() => {
    if (failed) {
      report(failed)
    }
  }, [failed])
  const tabs = view.tabs ?? noTabs,
    active = view.active ?? view.board.run
  const terminal = tabs.find((t) => t.id === active)?.terminal
  const pick = (id: string) => send('pick', id)
  const parent = terminal ? undefined : view.board.nodes.find((n) => n.id === node?.parent)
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
        !(e.ctrlKey || held(e)) ||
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
          : held(e) && /^[1-9]$/.test(e.key)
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
      {node && parent ? (
        <AgentTitle node={node} parent={parent} open={open} />
      ) : (
        <Tabs
          tabs={tabs}
          active={active}
          pick={pick}
          close={close}
          move={(id, text) => send('move', id, text)}
          create={(term) => send(term ? 'newTerminal' : 'new')}
          connect={() => show('connect')}
          menu={(child) => (
            <Menu view={view} about={settings} share={() => show('share')}>
              {child}
            </Menu>
          )}
        />
      )}
      <span className="spacer" />
      <GuestMark view={view} />
      {view.remote && <RemoteMark remote={view.remote} />}
      {panel === 'share' && <SharePanel view={view} close={() => show(undefined)} />}
      {panel === 'connect' && <Connect computers={view.computers} close={() => show(undefined)} />}
      {!terminal && node?.interactive && !node.archived && (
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
      {!terminal && node?.swapped && (
        <time
          className="text-xs text-muted-foreground whitespace-nowrap"
          dateTime={new Date(node.swapped).toISOString()}
        >
          Refreshed{' '}
          {new Date(node.swapped).toLocaleTimeString([], {
            hour: 'numeric',
            minute: '2-digit'
          })}
        </time>
      )}
      {!terminal && node && <ConnectorButton node={node} terminal={() => change(true)} />}
      <Button variant="ghost" size="sm" className="short" onClick={back}>
        <Network />
        Map
      </Button>
      {!terminal && node && !node.archived && !node.helper && !node.closing && (
        <Button
          variant="outline"
          size="sm"
          className="reload"
          aria-label="Reload"
          title={
            node.reloading
              ? `${called(node)} is being reloaded: ${node.reloading.toLowerCase()}`
              : node.reloadWhenFree
                ? `${waitingFor}. Click to cancel.`
                : `Reload ${called(node)}`
          }
          disabled={node.state === 'Paused' || !!node.reloading}
          data-busy={!!node.reloading || undefined}
          aria-pressed={!!node.reloadWhenFree || undefined}
          onClick={() => {
            if (node.reloadWhenFree) {
              send('reload', node.id, 'cancel')
            } else if (waits) {
              setSure(false)
              reloadAsk.current?.showModal()
            } else {
              // Mid turn it waits for the turn to end; the label says so at once.
              send('reload', node.id)
            }
          }}
        >
          {node.reloading ? <Spinner /> : <RotateCw />}
          {node.reloading
            ? 'Reloading…'
            : node.reloadAgain && node.reloadWhenFree
              ? 'Waits to reload'
              : node.reloadWhenFree
                ? holdup && waits && node.reloadWhenFree !== 'now'
                  ? holdup.helpers.length
                    ? 'Reloads when helpers finish'
                    : `Reloads after ${holdup.step?.name}`
                  : 'Reloads when this turn ends'
                : 'Reload'}
        </Button>
      )}
      <dialog ref={reloadAsk} className="confirm-tab reload-ask">
        <strong>
          {sure ? `Stop ${one ? 'it' : 'them'} and reload now?` : holdup && holdingText(holdup)}
        </strong>
        <p>
          {sure
            ? 'Unfinished work is lost. What was already reported goes into the handover.'
            : `Reloading ${node ? called(node) : 'this chat'} now would stop ${one ? 'it' : 'them'}.`}
        </p>
        <div className="line">
          {sure ? (
            <>
              <Button variant="ghost" autoFocus onClick={() => setSure(false)}>
                Keep them working
              </Button>
              <Button
                onClick={() => {
                  reloadAsk.current?.close()
                  send('reload', node?.id, 'now')
                }}
              >
                Stop and reload
              </Button>
            </>
          ) : (
            <>
              <Button variant="ghost" onClick={() => setSure(true)}>
                Reload now and stop {one ? 'it' : 'them'}
              </Button>
              <Button
                autoFocus
                onClick={() => {
                  reloadAsk.current?.close()
                  send('reload', node?.id, 'wait')
                }}
              >
                Reload when {one ? 'it is' : 'they are'} done
              </Button>
            </>
          )}
        </div>
      </dialog>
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
              void command({
                action: 'closeTab',
                id: confirm?.id,
                force: true
              }).catch(report)
            }}
          >
            Close
          </Button>
        </div>
      </dialog>
      <PanelSize id="chat" />
    </header>
  )
}
