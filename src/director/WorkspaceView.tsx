import { useEffect, useState, useMemo } from 'react'
import { Sun, Moon } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { ProgramFooter } from './ProgramFooter'
import { Shell } from './Shell'
import { LastScreen, lasting } from './LastScreen'
import { Bar } from './Bar'
import { Settings } from 'lucide-react'
import { Tooltip, TooltipTrigger, TooltipContent } from '@/components/ui/tooltip'
import { Welcome } from './Welcome'
import { Conversation } from './Conversation'
import { Team } from '../../design/agent-map/Team'
import { useEntrances } from './entrances'
import { usePanes } from './panes'
import { usePanelKeys } from './panel-keys'
import { PanelSize } from './PanelSize'
import { usePanelPrefs, zoomOf } from './panel-prefs'
import { command, send } from './client'
import { Manager } from './Manager'
import { Agents } from './Agents'
import { Strip } from './Strip'
import { boardScripts, mapBoard } from './board'
import { useUnsent } from './unsent'
import { contextMenu } from './Copy'
import { missingReading, type View } from './shared'
import { RemoteState, RemoteDelay, notSeen } from './Remote'

export function Workspace({ view, about }: { view: View; about: () => void }) {
  const stripKey = view.remote ? view.board.run : ''
  usePanes(stripKey)
  usePanelKeys()
  const chatZoom = zoomOf(usePanelPrefs(), 'chat') / 100
  const font = Math.round((view.settings?.font ?? 14) * chatZoom)
  useEntrances()
  const [now, tick] = useState(Date.now)
  useEffect(() => {
    const t = setInterval(() => tick(Date.now()), 1000)
    return () => clearInterval(t)
  }, [])
  const dark = document.documentElement.classList.contains('dark')
  const tabs = view.tabs ?? []
  const active = tabs.find((t) => t.id === view.active)
  const term = active?.terminal
  const [reason, capacity] = useState('Waiting for a memory reading before starting another agent.')
  useEffect(() => {
    const timer = setTimeout(
      () => capacity((reason) => (reason.startsWith('Waiting') ? missingReading : reason)),
      3000
    )
    return () => clearTimeout(timer)
  }, [])
  const { unsent, keep } = useUnsent()
  const [small, toggle] = useState(true)
  const [listing, list] = useState(false)
  const board = view.board
  const director = board.nodes[0]
  const unseen = notSeen(view)
  const node =
    board.nodes.find((x) => x.id === view.selected && !x.removed && !x.closing) ?? director
  useEffect(() => {
    if (director?.completedTurn && director.model && !director.model.startsWith('<')) {
      localStorage.setItem(`model.${director.agent}`, director.model)
    }
  }, [director?.completedTurn, director?.model, director?.agent])
  function pick(id: string) {
    void command({ action: 'select', id, run: view.board.run }).catch(() => {})
    toggle(true)
  }
  const [views, chooseView] = useState<Record<string, boolean>>(() =>
    JSON.parse(sessionStorage.getItem('director-views') || '{}')
  )
  // Chat or Terminal stays when the window is loaded again; a new start of the app begins anew.
  useEffect(() => sessionStorage.setItem('director-views', JSON.stringify(views)), [views])
  const showing =
    !!node &&
    !node.archived &&
    !term &&
    (!!view.launchError || (!!node.interactive && views[node.id] !== false))
  const [notice, dismiss] = useState(view.setupNotice)
  useEffect(() => dismiss(view.setupNotice), [view.setupNotice])
  useEffect(contextMenu, [])
  useEffect(() => {
    if (!notice) {
      return
    }
    const timer = setTimeout(() => dismiss(undefined), 10000)
    return () => clearTimeout(timer)
  }, [notice])
  const gear = (
    <>
      <Tooltip>
        <TooltipTrigger asChild>
          <Button
            variant="ghost"
            size="icon-sm"
            className="settings-gear"
            aria-label="Settings"
            onClick={about}
          >
            <Settings />
          </Button>
        </TooltipTrigger>
        <TooltipContent side="top">Settings</TooltipContent>
      </Tooltip>
      <RemoteDelay remote={view.remote} />
    </>
  )
  const scripts = useMemo(() => boardScripts(board), [board])
  const visible = useMemo(() => {
    return mapBoard(board, now)
  }, [board, now])
  return (
    <main className={small ? '' : 'mapOnly'}>
      <section className="chat">
        <Bar
          showing={showing}
          change={(v) => chooseView({ ...views, [node.id]: v })}
          view={view}
          node={node}
          settings={about}
          back={() => toggle(false)}
          open={pick}
        />
        {view.remote && !!director && (
          <RemoteState remote={view.remote} bare={false} id={view.board.run} gap={view.keyGap} />
        )}
        {!term && node?.reloadError && (
          <div className="reload-failed" role="alert">
            {node.reloadError}{' '}
            {node.reloadFailedAt && (
              <time dateTime={new Date(node.reloadFailedAt).toISOString()}>
                {new Date(node.reloadFailedAt).toLocaleTimeString([], {
                  hour: 'numeric',
                  minute: '2-digit'
                })}
              </time>
            )}
          </div>
        )}
        {notice && (
          <div className="setup-notice" role="status" title={notice}>
            {notice}
          </div>
        )}
        <div
          className="shells"
          hidden={listing || (!term && !(showing && (node.screen || lasting(view, node))))}
        >
          {tabs
            .filter((t) => t.terminal)
            .map((t) => (
              <Shell
                key={t.id}
                tab={t}
                active={t === active}
                recent={view.recent ?? []}
                font={font}
              />
            ))}
          {view.screens?.map((key) => (
            <Shell
              key={key}
              tab={{ id: key, live: true, state: '', folder: '' }}
              remote={!!view.remote}
              active={showing && node.screen === key}
              program={
                node?.screen === key
                  ? {
                      name: node.agent === 'claude' ? 'Claude' : 'Codex',
                      issue: node.terminalIssue,
                      retry: () => send('retryTerminal', node.id, key)
                    }
                  : undefined
              }
              font={font}
              recent={[]}
            />
          ))}
          {showing && lasting(view, node) && <LastScreen key={node.id} node={node} font={font} />}
        </div>
        {showing && !listing && (
          <ProgramFooter
            gear={gear}
            node={node}
            view={view}
            chat={() => chooseView({ ...views, [node.id]: false })}
          />
        )}
        {listing && (
          <Agents
            view={view}
            now={now}
            close={() => list(false)}
            open={(id) => (pick(id), list(false))}
          />
        )}
        {!term &&
          !showing &&
          !listing &&
          (node ? (
            <Conversation
              gear={gear}
              terminal={() => chooseView({ ...views, [node.id]: true })}
              key={view.board.run}
              view={view}
              node={node}
              pick={pick}
              draft={unsent(node.id)}
              edit={(next) => keep(node.id, next)}
            />
          ) : view.remote ? (
            <RemoteState remote={view.remote} bare id={view.board.run} gap={view.keyGap} />
          ) : (
            <div className="welcome-scroll">
              <Welcome key={view.board.run} view={view} />
            </div>
          ))}
        {!term &&
          !showing &&
          !listing &&
          (!node || node.archived || node.helper || node.closing || node.removed) &&
          gear}
      </section>
      <aside>
        <Team
          terminal={term}
          unseen={unseen}
          board={visible}
          scripts={scripts}
          remove={(n) => send('remove', n.id)}
          rename={(n, name) => send('rename', n.id, name)}
          detach={(n) => send('detach', n.id)}
          selected={node?.id ?? ''}
          select={(n) => pick(n.id)}
          tell={(item) => {
            pick(director.id)
            keep(director.id, (now) => `${now + item.text}\n`)
          }}
          listControls={<PanelSize id="list" />}
          controls={
            <>
              <PanelSize id="map" />
              {director && !term ? (
                <Manager key={view.board.run} view={view} pick={pick} reason={reason} />
              ) : null}
              <Button variant="ghost" size="sm" className="short" onClick={() => list((x) => !x)}>
                Agents
              </Button>
              <Button
                variant="ghost"
                size="sm"
                className="short"
                onClick={() => (list(false), toggle(true))}
              >
                Chat
              </Button>
              <Button
                variant="ghost"
                size="icon-sm"
                aria-label="Theme"
                onClick={() =>
                  send(
                    'theme',
                    undefined,
                    document.documentElement.classList.contains('dark') ? 'light' : 'dark'
                  )
                }
              >
                {dark ? <Sun /> : <Moon />}
              </Button>
            </>
          }
        >
          <Strip
            // Each computer has readings of its own.
            key={stripKey}
            unseen={unseen}
            now={now}
            onCapacity={capacity}
            view={view}
            optimize={() => {
              if (!director) {
                toggle(true)
              } else {
                send('optimize')
              }
            }}
          />
        </Team>
      </aside>
    </main>
  )
}
