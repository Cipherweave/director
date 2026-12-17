import { appendToNativeChatComposerDraft } from '../native-chat/drafts/native-chat-composer-draft-store'
import { structuredAgentSessionDraftScopeKey } from '../native-chat/drafts/native-chat-draft-scope'
import { Computer } from './Computer'
import { useSplit } from './splits'
import { useEffect, useState, useRef, lazy, Suspense } from 'react'
import { Plus, X } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { ResizeHandle } from '@/components/pane-resize/PaneSplitResizeHandle'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import type { AgentBoard, AgentNode } from '../../../../shared/agent-map/types'
import { finished, viewing } from './retirement'
import { Team } from './Team'
import { toggleAgentMap } from './switch'
import { launchDirector, openNode, readMap, readPin, releaseNode, type Pin } from './service'
import './team.css'

const Director = lazy(() => import('./Director'))
function withSteps(next: AgentBoard, old: AgentBoard | null) {
  const last = new Map(old?.nodes.map((n) => [n.id, n]))
  const nodes = next.nodes.map((n) => {
    const previous = last.get(n.id)
    if (!previous) {
      return n
    }
    const steps = previous.steps ?? []
    return {
      ...n,
      archived: n.state === 'Done' && previous.archived,
      retired: n.state === 'Done' && previous.retired,
      steps: n.line === previous.line ? steps : [...steps, previous.line].slice(-100)
    }
  })
  const present = new Set(nodes.map((n) => n.id))
  old?.nodes.forEach((n, index) => {
    if (n.helper && !present.has(n.id) && n.parent && present.has(n.parent)) {
      nodes.splice(index, 0, { ...n, retired: true, state: n.state === 'Done' ? 'Done' : 'Idle' })
    }
  })
  return { ...next, nodes }
}
function Board({ pin, close, leave }: { pin: Pin; close: React.ReactNode; leave: () => void }) {
  const [board, show] = useState<AgentBoard | null>(null)
  const [selected, select] = useState('')
  const [offline, lost] = useState(false)
  const inFlight = useRef(new Set<string>())
  const current = useRef('')
  useEffect(() => {
    if (!board || offline) {
      return
    }
    for (const node of board.nodes) {
      if (inFlight.current.has(node.id) || !finished(board, node, selected, Date.now())) {
        continue
      }
      inFlight.current.add(node.id)
      void releaseNode(pin, node)
        .then((released) => {
          if (!released || viewing(node, current.current)) {
            return
          }
          show(
            (prev) =>
              prev && {
                ...prev,
                nodes: prev.nodes.map((n) =>
                  n.id === node.id && finished(prev, n, current.current, Date.now())
                    ? { ...n, retired: true }
                    : n
                )
              }
          )
        })
        .catch(() => lost(true))
        .finally(() => inFlight.current.delete(node.id))
    }
  }, [board, offline, pin, selected])
  useEffect(() => {
    if (!board?.nodes.some((n) => n.retired && n.id !== selected)) {
      return
    }
    const delay = window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 0 : 560
    const timer = setTimeout(
      () =>
        show(
          (prev) =>
            prev && {
              ...prev,
              nodes: prev.nodes
                .filter((n) => !n.helper || !n.retired || n.id === selected)
                .map((n) =>
                  n.retired && !n.helper
                    ? { ...n, retired: false, archived: !viewing(n, current.current) }
                    : n
                )
            }
        ),
      delay
    )
    return () => clearTimeout(timer)
  }, [board, selected])
  useEffect(() => {
    let disposed = false
    let timer: ReturnType<typeof setTimeout>
    async function read() {
      try {
        const data = await readMap(pin)
        if (!disposed) {
          show((prev) => withSteps(data, prev))
          lost(false)
        }
      } catch {
        if (!disposed) {
          lost(true)
        }
      }
      if (!disposed) {
        timer = setTimeout(read, 3000)
      }
    }
    void read()
    return () => {
      disposed = true
      clearTimeout(timer)
    }
  }, [pin])
  function pick(n: AgentNode) {
    current.current = n.id
    select(n.id)
    openNode(pin, n)
    if (window.matchMedia('(max-width:760px)').matches) {
      toggleAgentMap()
    }
  }
  const controls = (
    <>
      <Button variant="ghost-inset" size="icon-sm" aria-label="New run" onClick={leave}>
        <Plus />
      </Button>
      {close}
    </>
  )
  return (
    <>
      {offline && (
        <div role="status" className="px-3 text-sm">
          Connection lost. Retrying…
        </div>
      )}
      {board ? (
        <>
          <Team
            onTell={(id, text) =>
              appendToNativeChatComposerDraft(structuredAgentSessionDraftScopeKey(id), {
                text: `${text}\n`,
                images: []
              })
            }
            board={board}
            selected={selected || board.nodes[0].id}
            select={pick}
            paused={offline}
            controls={controls}
          />
          <Computer pin={pin} selected={selected} board={board} offline={offline} />
        </>
      ) : (
        <div className="flex items-center justify-end">
          {!offline && 'Loading…'}
          {controls}
        </div>
      )}
    </>
  )
}
export default function Panel() {
  const [pin, setPin] = useState(readPin)
  const [form, setForm] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, fail] = useState('')
  const workspace = useAppStoreKey('activeWorktreeId')
  const chat = useSplit('chat')
  const close = (
    <Button
      variant="ghost-inset"
      size="icon-sm"
      aria-label="Close agent map"
      onClick={toggleAgentMap}
    >
      <X />
    </Button>
  )
  return (
    <>
      <ResizeHandle direction="horizontal" gutter {...chat} />
      <aside className="agent-map-panel" style={{ flex: 1 - chat.ratio }}>
        {error && (
          <div className="p-2 text-sm" role="alert">
            {error}
          </div>
        )}
        {pin && !form ? (
          <Board key={pin.run} pin={pin} close={close} leave={() => setForm(true)} />
        ) : (
          <>
            <div className="flex items-center justify-end">
              {form && (
                <Button variant="ghost" disabled={busy} onClick={() => setForm(false)}>
                  Cancel
                </Button>
              )}
              {close}
            </div>
            {!form ? (
              <div className="m-auto flex flex-col items-center gap-3 text-sm">
                <p>Start a run to see your team and checklist.</p>
                <Button onClick={() => setForm(true)}>Start a Director</Button>
                <Button variant="ghost" onClick={() => setForm(true)}>
                  Optimize
                </Button>
              </div>
            ) : workspace ? (
              <Suspense fallback={null}>
                <Director
                  workspace={workspace}
                  busy={busy}
                  start={(agent, model, goal, roles) => {
                    setBusy(true)
                    fail('')
                    void launchDirector(workspace, agent, model, goal, roles, (next) => {
                      localStorage.setItem('agentMap.pin', JSON.stringify(next))
                      setPin(next)
                      setForm(false)
                    })
                      .catch((e) => fail(String(e)))
                      .finally(() => setBusy(false))
                  }}
                />
              </Suspense>
            ) : (
              <p>Open a workspace to start.</p>
            )}
          </>
        )}
      </aside>
    </>
  )
}
