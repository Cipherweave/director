import { ResizeHandle } from '../pane-resize/PaneSplitResizeHandle'
import { useStacked, useSplit } from './splits'
import { useLayoutEffect, useEffect, useRef, useState, type ReactNode } from 'react'
import { ChevronRight, Network } from 'lucide-react'
import { Button } from '@/components/ui/button'
import type { AgentBoard, AgentNode } from '../../../../shared/agent-map/types'
import { Checklist } from './Checklist'
import { Row, Fold, Branch } from './Rows'
export function Team({
  board,
  selected,
  select,
  controls,
  remove,
  onTell,
  empty,
  paused = false,
  grow = false
}: {
  board: AgentBoard
  selected: string
  select: (n: AgentNode) => void
  controls?: ReactNode
  remove?: (id: string) => void
  empty?: ReactNode
  onTell?: (id: string, text: string) => void
  paused?: boolean
  grow?: boolean
}) {
  const nodes = board.nodes.filter((n) => !n.archived)
  const [root, ...rest] = nodes
  const [now, tick] = useState(Date.now)
  const [fold, toggle] = useState<Record<string, boolean>>({})
  const [initial] = useState(() => new Set(grow ? [] : nodes.map((n) => n.id)))
  const host = useRef<HTMLDivElement>(null)
  const stack = useStacked()
  const split = useSplit(stack ? 'stack' : 'map')
  const [wide, setWide] = useState(false)
  useLayoutEffect(() => {
    const el = host.current
    if (!el) {
      return
    }
    function measure() {
      if (!el) {
        return
      }
      el.closest<HTMLElement>('.am-team')?.style.setProperty(
        '--hair',
        `${1 / (window.devicePixelRatio * (window.innerWidth >= 2300 ? 1.2 : 1))}px`
      )
      const tops = el.querySelectorAll<HTMLElement>('.am-branch .am-top')
      let minimum = 0
      for (const top of tops) {
        const fields = Array.from(top.children).slice(1)
        const width = fields.reduce(
          (total, field) => total + Math.max(field.scrollWidth, field.clientWidth),
          0
        )
        minimum = Math.max(
          minimum,
          width +
            8 * (fields.length - 1) +
            (top.closest('.am-children,[data-direct-helper=true]') ? 68 : 44)
        )
      }
      setWide(
        el.clientWidth >= Math.max(780, (2 * minimum + 96) * (window.innerWidth >= 2300 ? 1.2 : 1))
      )
    }
    measure()
    const observer = new ResizeObserver(measure)
    window.addEventListener('resize', measure)
    observer.observe(el)
    return () => {
      observer.disconnect()
      window.removeEventListener('resize', measure)
    }
  }, [nodes])
  useEffect(() => {
    if (paused) {
      return
    }
    const t = setInterval(() => tick(Date.now()), 1000)
    return () => clearInterval(t)
  }, [paused])
  const waits = nodes
    .filter((n) => n.state === 'Waiting for you')
    .sort((a, b) => (a.since ?? a.start) - (b.since ?? b.start))
  const managers = rest.filter((n) => n.parent === root?.id)
  const row = (
    node: AgentNode,
    compact = false,
    branch?: { open: boolean; toggle: () => void }
  ) => (
    <Row
      remove={remove}
      branch={branch}
      key={node.session ?? node.id}
      node={node}
      chosen={selected === node.id}
      compact={compact}
      now={now}
      animate={!initial.has(node.id)}
      select={select}
    />
  )
  function manager(n: AgentNode) {
    const children = rest.filter((c) => c.parent === n.id)
    const dense = children.length > 4
    const done = dense ? children.filter((c) => c.state === 'Done') : []
    const branch = (c: AgentNode) => (
      <Branch leaving={c.retired && c.id !== selected} key={c.id} animate={!initial.has(c.id)}>
        {row(c, dense)}
      </Branch>
    )
    const k = `manager:${n.id}`
    const open = fold[k] ?? true
    return (
      <Branch
        leaving={n.retired && (n.closing || n.id !== selected)}
        directHelper={Boolean(n.helper)}
        key={n.id}
        animate={!initial.has(n.id)}
      >
        {row(
          n,
          false,
          children.length ? { open, toggle: () => toggle({ ...fold, [k]: !open }) } : undefined
        )}
        {children.length > 0 && (
          <div className="am-children" data-open={open}>
            <Fold open={open}>
              {children.filter((c) => !done.includes(c)).map(branch)}
              {done.length > 0 && (
                <>
                  <Button
                    variant="ghost-inset"
                    size="sm"
                    className="am-finished"
                    aria-expanded={!!fold[n.id]}
                    onClick={() => toggle({ ...fold, [n.id]: !fold[n.id] })}
                  >
                    <ChevronRight />
                    {done.length} done
                  </Button>
                  <Fold open={!!fold[n.id]}>{done.map(branch)}</Fold>
                </>
              )}
            </Fold>
          </div>
        )}
      </Branch>
    )
  }
  const columns = wide && managers.length > 1 ? 2 : 1
  return (
    <div className="am-team" data-paused={paused} data-stack={stack}>
      <div className="am-map" style={{ flex: split.ratio }} ref={host}>
        <div className="am-toolbar">
          <Network size={16} />
          <strong>Agent map</strong>
          <small>{nodes.length}</small>
          <span style={{ flex: 1 }} />
          {waits.length > 0 && (
            <Button
              variant="ghost"
              size="sm"
              className="am-wait"
              onClick={() => {
                const oldest = waits[0]
                if (oldest.parent) {
                  toggle({ ...fold, [`manager:${oldest.parent}`]: true })
                }
                select(oldest)
                requestAnimationFrame(() =>
                  host.current?.querySelector<HTMLElement>('[data-current="true"]')?.focus()
                )
              }}
            >
              {waits.length} waiting for you
            </Button>
          )}
          {controls}
        </div>

        <div
          className="am-tree scrollbar-sleek"
          onKeyDown={(e) => {
            const buttons = Array.from(
              e.currentTarget.querySelectorAll<HTMLButtonElement>('[data-agent]')
            ).filter((b) => !b.closest('[inert]'))
            const i = buttons.indexOf(e.target as HTMLButtonElement)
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
                End: buttons.length - 1
              } as Record<string, number>
            )[e.key]
            if (j !== undefined) {
              e.preventDefault()
              buttons[Math.max(0, Math.min(j, buttons.length - 1))]?.focus()
            }
          }}
        >
          {root ? (
            <div className="am-root" key={root.session}>
              {row(root)}
            </div>
          ) : (
            empty
          )}
          {managers.length > 0 && (
            <div className="am-columns" data-pair={columns === 2}>
              {Array.from({ length: columns }, (_, i) => (
                <div key={i}>{managers.filter((_, j) => j % columns === i).map(manager)}</div>
              ))}
            </div>
          )}
        </div>
      </div>
      <ResizeHandle direction={stack ? 'vertical' : 'horizontal'} gutter {...split} />
      <div className="am-right" style={{ flex: 1 - split.ratio }}>
        <Checklist onTell={onTell} board={board} select={select} now={now} />
      </div>
    </div>
  )
}
