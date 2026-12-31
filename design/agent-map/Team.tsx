import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { ChevronRight, ListChecks, Network, Plus } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { createPortal } from 'react-dom'
import { called } from '@/../../shared/agent-map/names'
import type { AgentBoard, AgentNode, ItemMark, MapArea } from '@/../../shared/agent-map/types'
import { itemCounts, itemWords } from '@/../../shared/agent-map/layers'
import { visibleSections } from '@/../../shared/agent-map/sections'
import { Spinner } from './Spinner'
import { Facts, Mark, Task, type TaskItem } from './Task'
import { Done } from './Done'
import { Fold } from './Fold'
import { Logo, Rows } from './Rows'
import { useLinks } from './Links'
import './rows.css'
import './marks.css'
import { picked } from './press'

type Sec = MapArea & { checks: TaskItem[] }
const MODELS = [
  ['claude', 'Opus 4.7'],
  ['codex', 'GPT 6.1'],
  ['gemini', 'Gemini Pro']
]
function AddManager({
  at,
  close,
  add
}: {
  at: { right: number; top: number }
  close: () => void
  add: (m: { name: string; job: string; agent: string; model: string }) => void
}) {
  const el = useRef<HTMLFormElement>(null)
  const [name, setName] = useState(''),
    [job, setJob] = useState(''),
    [pick, setPick] = useState(0)
  useEffect(() => {
    el.current?.querySelector('input')?.focus()
    const key = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        close()
      }
    }
    const down = (e: PointerEvent) => {
      const n = e.target as Element
      if (!el.current?.contains(n) && !n.closest('.am-add')) {
        close()
      }
    }
    addEventListener('keydown', key)
    addEventListener('pointerdown', down)
    return () => {
      removeEventListener('keydown', key)
      removeEventListener('pointerdown', down)
    }
  }, [])
  const ok = name.trim().length > 0
  return createPortal(
    <form
      ref={el}
      className="am-detail am-new-manager"
      role="dialog"
      aria-label="New manager"
      data-in="true"
      style={{
        right: `calc(${at.right}px / var(--z,1))`,
        top: `calc(${at.top}px / var(--z,1))`,
        transformOrigin: 'right top'
      }}
      onSubmit={(e) => {
        e.preventDefault()
        if (!ok) {
          return
        }
        add({ name: name.trim(), job: job.trim(), agent: MODELS[pick][0], model: MODELS[pick][1] })
        close()
      }}
    >
      <strong>New manager</strong>
      <label>
        <span>Name</span>
        <input
          value={name}
          maxLength={24}
          onChange={(e) => setName(e.target.value)}
          placeholder="Marketing"
        />
      </label>
      <label>
        <span>What it looks after</span>
        <textarea
          value={job}
          rows={3}
          maxLength={240}
          onChange={(e) => setJob(e.target.value)}
          placeholder="Posts and replies on X, every day"
        />
      </label>
      <div className="am-models" role="radiogroup" aria-label="Model">
        {MODELS.map(([agent, model], i) => (
          <button
            type="button"
            key={model}
            role="radio"
            aria-checked={pick === i}
            onClick={() => setPick(i)}
          >
            <Logo agent={agent} />
            {model}
          </button>
        ))}
      </div>
      <footer>
        <small>Stays until you remove it.</small>
        <Button type="submit" size="sm" disabled={!ok}>
          Start
        </Button>
      </footer>
    </form>,
    document.body
  )
}
function Detail({
  item,
  x,
  y,
  close,
  openAgent,
  tell
}: {
  item: TaskItem & { mark: ItemMark }
  x: number
  y: number
  close: () => void
  openAgent: () => void
  tell: () => void
}) {
  const el = useRef<HTMLDivElement>(null)
  const [at, put] = useState<{ left: number; top: number; origin: string } | null>(null)
  useLayoutEffect(() => {
    const b = el.current!,
      z = Number(getComputedStyle(b).zoom) || 1,
      w = b.offsetWidth * z,
      h = b.offsetHeight * z,
      fitsRight = x + 12 + w < innerWidth - 8,
      fitsDown = y + 10 + h < innerHeight - 8
    const left = Math.max(8, Math.min(fitsRight ? x + 12 : x - 12 - w, innerWidth - w - 8)) / z,
      top = (fitsDown ? y + 10 : Math.max(8, Math.min(y - h - 10, innerHeight - h - 8))) / z
    put({ left, top, origin: (fitsRight ? 'left ' : 'right ') + (fitsDown ? 'top' : 'bottom') })
  }, [item.id, x, y])
  useEffect(() => {
    const from = document.activeElement as HTMLElement | null
    el.current?.focus({ preventScroll: true })
    const key = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        close()
        from?.focus({ preventScroll: true })
      }
    }
    const down = (e: PointerEvent) => {
      const n = e.target as Element
      if (!el.current?.contains(n) && !n.closest('.am-task')) {
        close()
      }
    }
    addEventListener('keydown', key)
    addEventListener('pointerdown', down)
    return () => {
      removeEventListener('keydown', key)
      removeEventListener('pointerdown', down)
    }
  }, [item.id])
  const d = item.detail ?? {}
  return createPortal(
    <div
      ref={el}
      key={item.id}
      className="am-detail scrollbar-sleek"
      role="dialog"
      aria-label={item.text}
      tabIndex={-1}
      data-in={!!at}
      style={{
        left: at?.left ?? 0,
        top: at?.top ?? 0,
        transformOrigin: at?.origin,
        visibility: at ? 'visible' : 'hidden'
      }}
    >
      <header>
        <Mark state={item.mark} item={item} />
        <strong>{item.text}</strong>
      </header>
      <p className="am-meta">{d.meta}</p>
      {d.linked && <p>Linked helpers: {d.linked}</p>}
      {d.what && <p>{d.what}</p>}
      {d.done && (
        <>
          <h4>Done when</h4>
          <p>{d.done}</p>
        </>
      )}
      <h4>Where it stands</h4>
      <p className="am-stands">{itemWords(item.mark, item)}</p>
      {d.now && (
        <p>
          {d.now}
          {d.at && <small className="am-said">{d.at}</small>}
        </p>
      )}
      {item.mark !== 'done' && <Facts facts={item.facts} />}
      <footer>
        {item.state !== 'done' && (
          <Button variant="ghost" size="sm" onClick={tell}>
            Tell the Director
          </Button>
        )}
        <span style={{ flex: 1 }} />
        <Button variant="ghost" size="sm" onClick={openAgent}>
          Open {d.agent}
          <ChevronRight />
        </Button>
      </footer>
    </div>,
    document.body
  )
}
export function Team({
  terminal,
  children,
  unseen,
  empty,
  board,
  scripts,
  selected,
  select,
  tell,
  controls,
  listControls,
  paused = false,
  add,
  remove,
  recall,
  detach,
  rename
}: {
  rename?: (n: AgentNode, name: string) => void
  detach?: (n: AgentNode) => void
  recall?: (n: AgentNode) => void
  terminal?: boolean
  children?: ReactNode
  /** Nothing is known of this board yet, in words: then nothing is counted or called done. */ unseen?: string
  empty?: ReactNode
  board: AgentBoard
  scripts?: ReadonlyMap<string, AgentNode[]>
  selected: string
  select: (n: AgentNode) => void
  tell: (item: TaskItem) => void
  controls?: ReactNode
  listControls?: ReactNode
  paused?: boolean
  add?: (m: { name: string; job: string; agent: string; model: string }) => void
  remove?: (n: AgentNode) => void
}) {
  const [adding, setAdding] = useState<{ right: number; top: number } | null>(null)
  const { nodes, areas } = board
  const root = nodes[0]
  const [now, tick] = useState(Date.now)
  const [fold, toggle] = useState<Record<string, boolean>>({})
  useEffect(() => {
    if (paused) {
      return
    }
    const t = setInterval(() => tick(Date.now()), 1000)
    return () => clearInterval(t)
  }, [paused])
  const [seen, look] = useState<{ item: TaskItem; x: number; y: number } | null>(null)
  const waits = nodes
    .filter((n) => n.state === 'Waiting for you')
    .sort((a, b) => (a.since ?? a.start) - (b.since ?? b.start))
  const checks: TaskItem[] = areas.flatMap((a) => a.checks)
  const known = useRef<Set<string> | null>(null)
  const ids = checks.map((c) => c.id).join()
  useEffect(() => {
    // The first state is no news: it opens no section.
    if (unseen) {
      known.current = null
      return
    }
    const before = known.current
    known.current = new Set(checks.map((c) => c.id))
    if (!before) {
      return
    }
    const grew = areas.filter((a) => a.checks.some((c) => !before.has(c.id)))
    if (grew.length) {
      toggle((f) => ({ ...f, ...Object.fromEntries(grew.map((a) => [`area:${a.id}`, true])) }))
    }
  }, [ids, unseen])
  // In work only while its agent is on it now (the app says so); the drawing's samples say doing.
  const markOf = (c: TaskItem): ItemMark =>
    c.mark ?? (c.state === 'open' && c.ready ? 'ready' : c.state)
  const everyone = [...nodes, ...(board.finished ?? [])]
  const shell = useRef<HTMLDivElement>(null)
  useLinks(shell, board)
  return (
    <div
      ref={shell}
      className={terminal ? 'am-team terminal-mode' : 'am-team'}
      data-paused={paused}
    >
      <div inert={terminal} className="am-toolbar">
        <Network size={16} />
        <strong>Agent map</strong>
        {!unseen && <small>{nodes.filter((n) => n.agent !== 'task').length}</small>}
        <span style={{ flex: 1 }} />
        {waits.length > 0 && (
          <Button variant="ghost" size="sm" className="am-wait" onClick={() => select(waits[0])}>
            {waits.length} waiting for you
          </Button>
        )}
        {add && (
          <Button
            variant="ghost"
            size="sm"
            className="am-add"
            aria-label="Add a manager"
            aria-haspopup="dialog"
            aria-expanded={!!adding}
            onClick={(e) => {
              const b = e.currentTarget.getBoundingClientRect()
              setAdding(
                adding ? null : { right: Math.max(8, innerWidth - b.right), top: b.bottom + 6 }
              )
            }}
          >
            <Plus />
            <span>Manager</span>
          </Button>
        )}
        {controls}
        {adding && add && <AddManager at={adding} close={() => setAdding(null)} add={add} />}
      </div>
      {terminal && (
        <div className="terminal-note">Showing {root ? called(root) : 'Director'}&apos;s team</div>
      )}
      <div inert={terminal} className="am-scroll scrollbar-sleek">
        <div className="am-tree scrollbar-sleek">
          {root ? (
            <Rows
              nodes={nodes}
              scripts={scripts}
              finished={board.finished}
              selected={selected}
              now={now}
              select={select}
              remove={remove}
              detach={detach}
              rename={rename}
              recall={recall}
            />
          ) : (
            <div className="am-root">
              {empty ?? <span className="muted">{unseen ?? 'Your team appears here'}</span>}
            </div>
          )}
        </div>
        <div
          className="am-list scrollbar-sleek"
          onWheel={(e) => {
            e.currentTarget.dataset.touched = String(Date.now())
          }}
          onPointerDown={(e) => {
            e.currentTarget.dataset.touched = String(Date.now())
          }}
        >
          <div className="am-title">
            <ListChecks size={16} />
            <strong>Checklist</strong>
            {!unseen && (
              <small>
                {checks.some((c) => c.state !== 'done')
                  ? `${checks.filter((c) => c.state !== 'done').length} left`
                  : 'All done'}
              </small>
            )}
            {listControls}
          </div>
          {unseen && <div className="am-unseen muted">{unseen}</div>}
          {(() => {
            const asked = checks.filter((c) => markOf(c) === 'asks')
            return (
              asked.length > 0 && (
                <div className="am-section am-asked" role="group" aria-label="Waits for you">
                  {asked.map((item: TaskItem) => (
                    <Task
                      key={item.id}
                      item={item}
                      state="asks"
                      open={seen?.item.id === item.id}
                      onOpen={(item, x, y) =>
                        look(seen?.item.id === item.id ? null : { item, x, y })
                      }
                    />
                  ))}
                </div>
              )
            )
          })()}
          <Done
            areas={areas}
            now={now}
            shown={seen?.item.id}
            onOpen={(item, x, y) => look(seen?.item.id === item.id ? null : { item, x, y })}
          />
          {visibleSections<TaskItem, Sec>(areas as unknown as Sec[], everyone, nodes).map(
            ({ area, title: name, open: all }, i) => {
              const key = `area:${area.id}`
              const open = fold[key] ?? i === 0
              const counts = itemCounts(all.map(markOf))
              // What waits for the person stands on top, once.
              const here = all.filter((c) => markOf(c) !== 'asks')
              return (
                <div key={key} className="am-section" data-area={area.id}>
                  <Button
                    variant="ghost-inset"
                    className="am-area am-counted"
                    aria-expanded={open}
                    onClick={(e) => !picked(e) && toggle({ ...fold, [key]: !open })}
                  >
                    <ChevronRight />
                    <span className="am-head">
                      <span className="am-who">
                        <strong>{name}</strong>
                        {((area as { working?: boolean }).working ??
                          area.checks.some((c: TaskItem) => markOf(c) === 'doing')) && (
                          <span className="am-box">
                            <Spinner label="Being worked on" />
                          </span>
                        )}
                      </span>
                      {counts && (
                        <small key={counts} className="am-tick">
                          {counts}
                        </small>
                      )}
                    </span>
                  </Button>
                  <Fold open={open}>
                    {here.map((item: TaskItem) => (
                      <Task
                        key={item.id}
                        item={item}
                        leaving={item.filing}
                        state={markOf(item)}
                        open={seen?.item.id === item.id}
                        onOpen={(item, x, y) =>
                          look(seen?.item.id === item.id ? null : { item, x, y })
                        }
                      />
                    ))}
                  </Fold>
                </div>
              )
            }
          )}
          {seen &&
            (() => {
              const item = checks.find((c) => c.id === seen.item.id) ?? seen.item
              return (
                <Detail
                  item={{ ...item, mark: markOf(item) }}
                  x={seen.x}
                  y={seen.y}
                  close={() => look(null)}
                  openAgent={() => {
                    const n = everyone.find((n) => called(n) === item.detail?.agent)
                    if (n) {
                      select(n)
                    }
                    look(null)
                  }}
                  tell={() => {
                    tell(item)
                    look(null)
                  }}
                />
              )
            })()}
        </div>
      </div>
      {children}
    </div>
  )
}
