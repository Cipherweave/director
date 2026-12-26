// The agent map: rows of one height, two helpers beside each other. Where a row stands and how its
// line runs comes from the data (branches.ts), how they move from motion.ts; a row that changes redraws no other.
import {
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type CSSProperties,
  type ReactNode
} from 'react'
import { Bot, Check, ChevronRight, MoreHorizontal, SquareTerminal } from 'lucide-react'
import { useHover, type Over } from './Hover'
import { ClaudeIcon, OpenAIIcon } from '@/components/status-bar/accounts/provider-icons'
import gemini from '@/../../shared/agent-icons/gemini.png'
import type { AgentNode } from '@/../../shared/agent-map/types'
import { placed, reading, type Cell, type Halves } from '@/../../shared/agent-map/branches'
import type { Place as Spot } from '@/../../shared/agent-map/motion'
import { useMotion } from './motion-hook'
import {
  duration,
  rowFacts,
  rowMark,
  rowTime,
  stepWords,
  withTasks,
  type RowMark
} from '@/../../shared/agent-map/layers'
import { called, taskWord } from '@/../../shared/agent-map/names'
import { picked } from './press'
import './branches.css'
import './finished.css'

export function Logo({ agent }: { agent: string }) {
  if (agent === 'claude') return <ClaudeIcon size={16} />
  if (agent === 'codex' || agent === 'openai') return <OpenAIIcon size={16} />
  if (agent === 'gemini') return <img width={16} height={16} alt="Google" src={gemini} />
  if (agent === 'task') return <SquareTerminal size={16} strokeWidth={1.5} />
  return <Bot size={16} />
}
export const MEANS: Record<RowMark, string> = {
  working: 'Working',
  idle: 'Idle',
  paused: 'Paused',
  done: 'Finished',
  asks: 'Waiting for you',
  failed: 'Failed'
}
export function Mark({ mark, says }: { mark: RowMark; says?: string }) {
  return (
    <span className="map-mark" data-mark={mark} role="img" aria-label={says ?? MEANS[mark]}>
      {mark === 'done' && <Check strokeWidth={2.25} />}
    </span>
  )
}
/** From the middle of a mark to its edge: where a line touches it. */
const edgeOf = (n: AgentNode) =>
  n.agent !== 'task' && n.agent !== 'more' && rowMark(n) === 'done' ? 6 : 5
/** `leaving`: no longer in the team, still going. `rest`: the map stands still. */
type Place = Spot<AgentNode> & { leaving?: boolean; rest?: boolean }
const part = (p: { share: number; px: number }) => `calc(${p.share * 100}% + ${p.px}px)`
const place = (c: Place) =>
  ({
    '--at': c.line,
    '--indent': c.indent,
    '--edge': c.edge + 'px',
    '--x': part(c.left),
    width: `round(down, ${part(c.width)}, var(--px))`,
    zIndex: c.line,
    readingOrder: String(c.turn)
  }) as CSSProperties
/** The line from what started this agent into the middle of its mark. Drawn by the agent's own row, as long as the data says. */
function Branch({ cell }: { cell: Place }) {
  const b = cell.branch
  if (!b) return null
  const vars = {
    '--up': b.rows,
    '--from': cell.from + 'px',
    '--over': b.indent,
    '--apart': cell.apart + 'px'
  } as CSSProperties
  return (
    <span className="map-branch" data-kind={b.kind} style={vars}>
      {(b.kind === 'across' || !cell.rest) && (
        <>
          <i className="map-over" />
          <i className="map-turn" />
        </>
      )}
      <i className="map-bend" />
    </span>
  )
}
export type RowActions = {
  select: (n: AgentNode) => void
  remove?: (n: AgentNode) => void
  detach?: (n: AgentNode) => void
  rename?: (n: AgentNode, name: string) => void
}
/** How long a removed idle agent can be taken back. */
export const UNDO = 5000
type Mode = '' | 'actions' | 'confirm' | 'rename' | 'undo'
function Row({
  cell,
  chosen,
  now,
  act,
  over,
  recall
}: {
  over: Over
  cell: Place
  chosen: boolean
  now: number
  act: RowActions
  recall?: () => void
}) {
  const { node, level } = cell,
    el = useRef<HTMLDivElement>(null)
  const [mode, setMode] = useState<Mode>('')
  const mark = rowMark(node),
    step = stepWords(node),
    facts = rowFacts(node),
    worked = rowTime(node, now)
  const here = !node.closing && !node.retired,
    kept = !!node.kept && here,
    name = called(node),
    renames = here && !!act.rename
  const latest = useRef({ node, act })
  latest.current = { node, act }
  // Escape or a click anywhere else puts the row back.
  useEffect(() => {
    if (!mode || mode === 'undo') return
    const key = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation()
        setMode('')
      }
    }
    const down = (e: PointerEvent) => {
      if (mode !== 'rename' && !el.current?.contains(e.target as Node)) setMode('')
    }
    addEventListener('keydown', key, true)
    addEventListener('pointerdown', down, true)
    return () => {
      removeEventListener('keydown', key, true)
      removeEventListener('pointerdown', down, true)
    }
  }, [mode])
  // An idle agent goes after a short Undo. One that starts working meanwhile stays.
  useEffect(() => {
    if (mode !== 'undo') return
    if (mark === 'working') {
      setMode('')
      return
    }
    let gone = false
    const go = () => {
      if (gone) return
      gone = true
      latest.current.act.remove?.(latest.current.node)
    }
    const t = setTimeout(go, UNDO)
    return () => clearTimeout(t)
  }, [mode, mark === 'working'])
  // Only what it is called here. Nothing typed: the name it was started with again.
  const save = (text: string) => {
    setMode('')
    const next = text.trim()
    if (next !== name) act.rename?.(node, next)
  }
  const more = renames || (kept && (act.remove || (act.detach && node.attached)))
  const button = (text: string, go: () => void, extra?: string) => (
    <button
      type="button"
      className="map-act"
      data-kind={extra}
      onClick={(e) => {
        e.stopPropagation()
        go()
      }}
    >
      {text}
    </button>
  )
  let right: ReactNode = (
    <>
      <span className="map-time" title={node.stopped ?? node.waitsFor}>
        {node.stopped
          ? 'Stopped'
          : node.state === 'Waiting'
            ? 'Queued'
            : mark === 'paused'
              ? 'Paused'
              : mark === 'asks'
                ? 'Waiting'
                : mark === 'failed'
                  ? 'Failed'
                  : step
                    ? step.state
                    : duration(worked)}
      </span>
      <span className="map-slot">
        {more && (
          <button
            type="button"
            className="map-more"
            aria-label={'Actions for ' + name}
            onClick={(e) => {
              e.stopPropagation()
              setMode('actions')
            }}
          >
            <MoreHorizontal />
          </button>
        )}
      </span>
    </>
  )
  if (mode === 'actions')
    right = (
      <span className="map-acts">
        {renames && button('Rename', () => setMode('rename'))}
        {kept &&
          act.detach &&
          node.attached &&
          button('Detach', () => {
            setMode('')
            act.detach!(node)
          })}
        {kept &&
          act.remove &&
          button('Remove', () => setMode(mark === 'working' ? 'confirm' : 'undo'))}
      </span>
    )
  if (mode === 'confirm')
    right = (
      <span className="map-acts">
        {button('Keep', () => setMode(''))}
        {button(
          'Remove',
          () => {
            setMode('')
            act.remove!(node)
          },
          'go'
        )}
      </span>
    )
  if (mode === 'undo')
    right = (
      <span className="map-acts">
        <span>Removed</span>
        {button('Undo', () => setMode(''))}
      </span>
    )
  if (recall) {
    right = <span className="map-acts">{button('Give it more work', recall)}</span>
  }
  return (
    <div
      ref={el}
      className="map-row"
      data-row={cell.leaving ? undefined : node.id}
      data-cell={node.id}
      inert={cell.leaving}
      data-state={node.state}
      data-mark={mark}
      data-mode={mode || undefined}
      data-current={chosen}
      data-level={level}
      data-leaving={cell.leaving || undefined}
      style={place(cell)}
      onMouseEnter={(e) => over.enter(node.id, e.currentTarget)}
      onMouseLeave={over.leave}
      onClick={(e) => {
        if (!picked(e)) act.select(node)
      }}
      onDoubleClick={(e) => {
        if (renames && !mode && !(e.target as Element).closest('.map-act,.map-more')) {
          e.preventDefault()
          getSelection()?.removeAllRanges()
          setMode('rename')
        }
      }}
    >
      <Branch cell={cell} />
      <span className="map-indent" />
      <Mark
        mark={step?.mark ?? mark}
        says={node.stopped ?? (node.state === 'Waiting' ? 'Queued' : step?.state)}
      />
      <span className="map-logo">
        <Logo agent={node.agent} />
      </span>
      {mode === 'rename' ? (
        <input
          className="map-rename"
          aria-label={'New name for ' + name}
          defaultValue={name}
          placeholder={node.name}
          maxLength={60}
          autoFocus
          onFocus={(e) => e.currentTarget.select()}
          onClick={(e) => e.stopPropagation()}
          onDoubleClick={(e) => e.stopPropagation()}
          onBlur={(e) => save(e.currentTarget.value)}
          onKeyDown={(e) => {
            e.stopPropagation()
            if (e.key === 'Enter') save(e.currentTarget.value)
          }}
        />
      ) : (
        <button
          type="button"
          className="map-open"
          data-agent={node.id}
          aria-pressed={chosen}
          aria-describedby={over.id === node.id ? 'map-hover' : undefined}
          onFocus={(e) => {
            if (e.currentTarget.matches(':focus-visible')) over.enter(node.id, el.current!)
          }}
          onBlur={over.leave}
          onKeyDown={(e) => {
            if (e.key === 'F2' && renames) {
              e.preventDefault()
              setMode('rename')
            }
          }}
        >
          <span className="map-name">{name}</span>
          {facts.model && <span className="map-model">{facts.model}</span>}
        </button>
      )}
      {mode !== 'rename' && right}
    </div>
  )
}
/** Something an agent left running: a quiet row of its own, with nothing to press but a look. */
function TaskRow({
  cell,
  now,
  over,
  press
}: {
  cell: Place
  now: number
  over: Over
  press: () => void
}) {
  const { node, level } = cell,
    more = node.agent === 'more',
    worked = rowTime(node, now),
    el = useRef<HTMLDivElement>(null)
  return (
    <div
      ref={el}
      className="map-row map-task"
      data-mark={more ? 'more' : 'working'}
      data-cell={node.id}
      inert={cell.leaving}
      data-leaving={cell.leaving || undefined}
      style={place(cell)}
      onMouseEnter={more ? undefined : (e) => over.enter(node.id, e.currentTarget)}
      onMouseLeave={over.leave}
      onClick={(e) => {
        if (!picked(e)) press()
      }}
    >
      <Branch cell={cell} />
      <span className="map-indent" />
      <Mark mark="working" />
      {!more && (
        <span className="map-logo">
          <Logo agent="task" />
        </span>
      )}
      <button
        type="button"
        className="map-open"
        data-agent={node.id}
        aria-describedby={over.id === node.id ? 'map-hover' : undefined}
        onFocus={(e) => {
          if (!more && e.currentTarget.matches(':focus-visible')) over.enter(node.id, el.current!)
        }}
        aria-label={more ? undefined : `${taskWord(node)}: ${node.name}`}
        onBlur={over.leave}
      >
        <span className="map-name">{more ? node.name : taskWord(node)}</span>
      </button>
      {!more && (
        <>
          <span className="map-time">{duration(worked)}</span>
          <span className="map-slot" />
        </>
      )}
    </div>
  )
}
function finishedGroups(nodes: AgentNode[], finished: AgentNode[]) {
  const active = new Set(nodes.map((n) => n.id))
  const archived = new Map(finished.map((n) => [n.id, n]))
  const groups = new Map<string, AgentNode[]>()
  for (const node of finished) {
    if (node.kept || active.has(node.id)) {
      continue
    }
    let parent = node.parent
    const seen = new Set([node.id])
    while (parent && !active.has(parent) && !seen.has(parent)) {
      seen.add(parent)
      parent = archived.get(parent)?.parent ?? null
    }
    const owner = parent && active.has(parent) ? parent : nodes[0]?.id
    if (!owner) {
      continue
    }
    const group = groups.get(owner)
    if (group) {
      group.push(node)
    } else {
      groups.set(owner, [node])
    }
  }
  return groups
}
function FinishedRows({
  cell,
  helpers,
  open,
  toggle,
  selected,
  select,
  over
}: {
  cell: Place
  helpers: AgentNode[]
  open: boolean
  toggle: () => void
  selected: string
  select: RowActions['select']
  over: Over
}) {
  const id = useId()
  return (
    <div
      className="map-row map-finished"
      data-cell={cell.node.id}
      data-leaving={cell.leaving || undefined}
      inert={cell.leaving}
      style={place(cell)}
      data-owner={cell.node.parent}
    >
      <button
        type="button"
        className="map-row map-fold"
        data-agent={cell.node.id}
        aria-controls={id}
        aria-expanded={open}
        onClick={toggle}
      >
        <span className="map-indent" />
        <span className="map-disclosure-icon">
          <ChevronRight size={14} aria-hidden="true" />
        </span>
        <span>{helpers.length} finished</span>
      </button>
      <div className="map-finished-body" id={id} data-open={open} inert={!open}>
        <div className="map-finished-items">
          {helpers.map((n) => (
            <div
              key={n.id}
              className="map-row"
              data-mark="done"
              data-current={selected === n.id}
              onMouseEnter={(e) => over.enter(n.id, e.currentTarget)}
              onMouseLeave={over.leave}
              onClick={(e) => {
                if (!picked(e)) {
                  select(n)
                }
              }}
            >
              <span className="map-indent" />
              <Mark mark="done" />
              <span className="map-logo">
                <Logo agent={n.agent} />
              </span>
              <button
                type="button"
                className="map-open"
                data-agent={n.id}
                aria-pressed={selected === n.id}
              >
                <span className="map-name">{called(n)}</span>
              </button>
            </div>
          ))}
        </div>
      </div>
    </div>
  )
}
const NO_FINISHED: AgentNode[] = []
export function Rows({
  nodes,
  finished = NO_FINISHED,
  selected,
  now,
  recall,
  ...act
}: {
  nodes: AgentNode[]
  finished?: AgentNode[]
  selected: string
  now: number
  recall?: (n: AgentNode) => void
} & RowActions) {
  const [open, setOpen] = useState<ReadonlySet<string>>(new Set())
  const [all, show] = useState<ReadonlySet<string>>(new Set())
  const list = useRef<HTMLDivElement>(null),
    [width, setWidth] = useState(0),
    [px, setPx] = useState(1)
  // The only things measured: how wide the map is, to know whether two names fit beside each other,
  // and how big a pixel of the screen is here, so that marks and lines stand on whole ones.
  useLayoutEffect(() => {
    const el = list.current
    if (!el) return
    const fit = () => {
      const zoom = (el as { currentCSSZoom?: number }).currentCSSZoom ?? 1
      setWidth(el.getBoundingClientRect().width / zoom)
      setPx(1 / (devicePixelRatio * zoom))
    }
    fit()
    const seen = new ResizeObserver(fit)
    seen.observe(el)
    addEventListener('resize', fit)
    return () => {
      seen.disconnect()
      removeEventListener('resize', fit)
    }
  }, [])
  // Which half each helper has: it keeps it while others come and go.
  const halves = useRef<Halves>(new Map())
  const groups = finishedGroups(nodes, finished)
  const groupsById = new Map(
    [...groups].map(([parent, helpers]) => [`finished:${parent}`, helpers])
  )
  const legacy = finished.filter((n) => n.kept && !nodes.some((active) => active.id === n.id))
  const toggles = [...groups].map(([parent, helpers]) => {
    const id = `finished:${parent}`
    return {
      ...helpers[0],
      id,
      parent,
      retired: false,
      separateRows: 1 + (open.has(id) ? helpers.length : 0)
    }
  })
  // Whoever is going is out of the count at once: the map moves on while it fades. It waits for those under it.
  const below = new Map<string, AgentNode[]>()
  for (const n of nodes)
    if (n.parent) {
      const list = below.get(n.parent)
      if (list) list.push(n)
      else below.set(n.parent, [n])
    }
  const gone = new Map<string, boolean>()
  const going = (n: AgentNode): boolean => {
    const known = gone.get(n.id)
    if (known !== undefined) return known
    gone.set(n.id, false)
    const all = !!(n.retired || (n as any).leaving) && (below.get(n.id) ?? []).every(going)
    gone.set(n.id, all)
    return all
  }
  const { cells, rows } = placed(
      [
        ...withTasks(
          [...nodes, ...legacy].filter((n) => !going(n)),
          all
        ),
        ...toggles
      ],
      width,
      halves.current
    ),
    marks = new Map(cells.map((c) => [c.node.id, edgeOf(c.node)]))
  // How far a half stands from its agent's left edge, both on whole pixels as the page rounds them.
  const edges = new Map(
      cells.map((c) => [c.node.id, Math.round((c.left.share * width + c.left.px) / px) * px])
    ),
    apart = (c: Cell<AgentNode>) => edges.get(c.node.id)! - (edges.get(c.node.parent ?? '') ?? 0)
  const order = reading(cells).flatMap(({ node: { id } }) => [
      id,
      ...(groupsById.get(id) ?? []).map((n) => n.id)
    ]),
    turn = new Map(order.map((id, i) => [id, i]))
  const spots = cells.map((c) => ({
    ...c,
    turn: turn.get(c.node.id)!,
    apart: apart(c),
    x: edges.get(c.node.id)!,
    edge: edgeOf(c.node),
    from: marks.get(c.node.parent ?? '') ?? marks.get(nodes[0].id) ?? 5
  }))
  const motion = useMotion(list, spots, rows, px, width > 0)
  // On the page the rows stay in the order they were made: a row that gets another manager is never put in anew.
  const made = useRef(new Map<string, number>()),
    count = useRef(0)
  for (const { node: n } of cells)
    if (!made.current.has(n.id)) made.current.set(n.id, count.current++)
  const age = (id: string) => made.current.get(id) ?? Infinity
  const shown = motion.rows
    .map((r) => ({ ...r.place, leaving: r.leaving, rest: motion.rest }))
    .sort((a, b) => age(a.node.id) - age(b.node.id) || 0)
  useEffect(() => {
    const here = new Set(shown.map((c) => c.node.id))
    for (const id of made.current.keys())
      if (!here.has(id) && !nodes.some((n) => n.id === id)) made.current.delete(id)
  })
  useEffect(() => {
    const here = new Set([...cells.map((c) => c.node.id), ...nodes.map((n) => n.id)])
    for (const id of halves.current.keys()) if (!here.has(id)) halves.current.delete(id)
  })
  const oldGroups = useRef(new Map<string, AgentNode[]>())
  for (const [id, helpers] of groupsById) oldGroups.current.set(id, helpers)
  useEffect(() => {
    const ids = new Set(shown.map((c) => c.node.id))
    for (const id of oldGroups.current.keys()) if (!ids.has(id)) oldGroups.current.delete(id)
  })
  const { over, panel } = useHover([...nodes, ...finished], now)
  const flip = (id: string) => show((old) => toggleId(old, id))
  return (
    <div
      className="map-rows"
      style={{ '--px': px + 'px' } as CSSProperties}
      onKeyDown={(e) => {
        const place = (b: HTMLElement) => turn.get(b.dataset.agent!) ?? order.length,
          all = Array.from(e.currentTarget.querySelectorAll<HTMLButtonElement>('[data-agent]'))
            .filter((b) => !b.closest('[inert]'))
            .sort((a, b) => place(a) - place(b)),
          i = all.indexOf(e.target as HTMLButtonElement)
        if (i === -1) {
          return
        }
        const j = (
          {
            ArrowDown: i + 1,
            ArrowRight: i + 1,
            ArrowUp: i - 1,
            ArrowLeft: i - 1,
            Home: 0,
            End: all.length - 1
          } as Record<string, number>
        )[e.key]
        if (j !== undefined) {
          e.preventDefault()
          all[Math.max(0, Math.min(j, all.length - 1))]?.focus()
        }
      }}
    >
      <div ref={list} className="map-list" style={{ '--rows': rows } as CSSProperties}>
        {shown.map((cell) => {
          const { node } = cell,
            helpers = groupsById.get(node.id) ?? oldGroups.current.get(node.id)
          if (helpers) {
            return (
              <FinishedRows
                key={node.id}
                cell={cell}
                helpers={helpers}
                open={open.has(node.id)}
                toggle={() => setOpen((old) => toggleId(old, node.id))}
                selected={selected}
                select={act.select}
                over={over}
              />
            )
          }
          if (node.agent === 'task' || node.agent === 'more') {
            return (
              <TaskRow
                key={node.id}
                cell={cell}
                now={now}
                over={over}
                press={() => (node.agent === 'more' ? flip(node.parent!) : over.press(node.id))}
              />
            )
          }
          return (
            <Row
              over={over}
              key={node.id}
              cell={cell}
              chosen={selected === node.id}
              now={now}
              act={act}
              recall={
                recall && legacy.includes(node)
                  ? () => {
                      recall(node)
                      act.select(node)
                    }
                  : undefined
              }
            />
          )
        })}
      </div>
      {panel}
    </div>
  )
}
function toggleId(ids: ReadonlySet<string>, id: string) {
  const next = new Set(ids)
  if (!next.delete(id)) {
    next.add(id)
  }
  return next
}
