import { useState } from 'react'
import { ChevronRight, Check, ListChecks } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Popover, PopoverAnchor, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import type { AgentBoard, AgentNode, MapCheck } from '../../../../shared/agent-map/types'
import { Building, Clipped, Fold, Work } from './Rows'

type Entry = { area: { name: string }; item: MapCheck; owner: AgentNode }
type PickNode = (node: AgentNode) => void
function date(value?: number) {
  return value ? new Date(value).toLocaleString() : undefined
}
function day(time: number) {
  if (!time) {
    return ''
  }
  const now = new Date()
  const then = new Date(time)
  if (now.toDateString() === then.toDateString()) {
    return 'Today'
  }
  return now.getTime() - time < 604800000
    ? then.toLocaleDateString(undefined, { weekday: 'short' })
    : then.toLocaleDateString('en-GB', { day: 'numeric', month: 'short' })
}
function Task({
  area,
  item,
  owner,
  root,
  onTell,
  select,
  working,
  filing,
  fresh,
  seen
}: {
  fresh: boolean
  seen: () => void
  root: AgentNode
  onTell?: (id: string, text: string) => void
  select: PickNode
  working: boolean
  filing: boolean
} & Entry) {
  const [initial] = useState(item.state)
  const [open, setOpen] = useState(false)
  const [point, anchor] = useState<DOMRect>()
  const done = item.state === 'done'
  const details = [
    ['Done when', item.doneWhen],
    [
      'Where it stands',
      [item.progress ?? (done ? 'Done' : working ? 'In progress' : 'Open'), item.proof]
        .filter(Boolean)
        .join(' ')
    ],
    ['Files', item.files]
  ]
  function go(node: AgentNode, tell = false) {
    if (tell && root.session) {
      onTell?.(root.session, item.text)
    }
    setOpen(false)
    select(node)
  }
  return (
    <Popover
      open={open}
      onOpenChange={(v) => {
        setOpen(v)
        if (v && fresh) {
          seen()
        }
      }}
    >
      {point && <PopoverAnchor virtualRef={{ current: { getBoundingClientRect: () => point } }} />}
      <PopoverTrigger asChild>
        <Button
          type="button"
          variant="ghost-inset"
          className="am-task"
          data-done={done}
          data-filing={filing && !open}
          aria-label={done ? `${item.text}, done` : item.text}
          onClick={(e) => {
            const r = e.currentTarget.getBoundingClientRect()
            anchor(
              new DOMRect(e.detail ? e.clientX : r.left, e.detail ? e.clientY : r.bottom, 1, 1)
            )
          }}
        >
          <span className="am-box" aria-hidden>
            {working ? (
              <Building />
            ) : (
              <span className="am-square">
                {done && <Check className={initial !== 'done' ? 'am-pop' : ''} />}
              </span>
            )}
          </span>
          <Work text={item.text} active={working} />
          {done && item.completed && (
            <small className={fresh ? 'am-new-tag' : undefined}>
              {fresh ? 'New' : day(item.completed)}
            </small>
          )}
        </Button>
      </PopoverTrigger>
      <PopoverContent
        aria-label={item.text}
        collisionPadding={12}
        sticky="always"
        side="left"
        align="start"
        sideOffset={8}
        className="am-detail max-h-[min(80vh,var(--radix-popover-content-available-height))] w-80 max-w-[calc(100vw-24px)] overflow-y-auto p-4 text-sm [overflow-wrap:anywhere]"
      >
        <div className="flex items-center gap-2">
          <span className="am-square shrink-0">
            {done ? <Check /> : working ? <Building /> : null}
          </span>
          <strong>{item.text}</strong>
        </div>
        <p className="mt-1 text-xs text-muted-foreground">
          {[area.name, owner.name, day(item.completed ?? item.updated ?? item.created ?? 0)]
            .filter(Boolean)
            .join(' · ')}
        </p>
        {item.why && <p className="mt-3 whitespace-pre-wrap">{item.why}</p>}
        <dl>
          {details.map(
            ([name, value]) =>
              value && (
                <div key={name} className="mt-2">
                  <dt className="text-xs text-muted-foreground">{name}</dt>
                  <dd className="whitespace-pre-wrap">{value}</dd>
                </div>
              )
          )}
        </dl>
        <footer className="mt-3 flex items-center justify-between gap-1">
          <Button size="sm" variant="ghost" onClick={() => go(root, true)}>
            Tell the Director
          </Button>
          <Button size="sm" variant="ghost" className="min-w-0" onClick={() => go(owner)}>
            <span className="truncate">Open {owner.name}</span>
          </Button>
        </footer>
      </PopoverContent>
    </Popover>
  )
}

export function Checklist({
  board,
  now,
  onTell,
  select
}: {
  board: AgentBoard
  now: number
  onTell?: (id: string, text: string) => void
  select: PickNode
}) {
  const { nodes, areas } = board
  const [fold, toggle] = useState<Record<string, boolean>>({})
  const [query, search] = useState('')
  const cacheKey = `agentMap.seen.${board.run}`
  const [seen, mark] = useState(
    () => new Set((localStorage.getItem(cacheKey) ?? '').split(',').filter(Boolean))
  )
  const unread = (item: MapCheck) => Boolean(item.completed && !seen.has(item.id))
  const root = nodes[0]
  const entries = areas.flatMap((a) =>
    a.checks.map((item) => ({
      item,
      area: a,
      owner: nodes.find((n) => n.id === (item.assignee ?? a.manager)) ?? root
    }))
  )
  const completed = ({ item }: Entry) => item.state === 'done'
  const archived = new Set(nodes.filter((n) => n.archived).map((n) => n.id))
  const history = entries
    .filter(
      (e) =>
        completed(e) &&
        (!e.item.completed ||
          now - e.item.completed >= 600000 ||
          archived.has(e.area.manager ?? ''))
    )
    .sort((a, b) => (b.item.completed ?? 0) - (a.item.completed ?? 0))
  const working = ({ item }: Entry) =>
    item.state === 'doing' ||
    (item.state === 'open' &&
      !!item.assignee &&
      nodes.some((n) => n.id === item.assignee && n.state === 'Working'))
  const count = history.filter(({ item }) => unread(item)).length
  const remaining = entries.filter((e) => !completed(e)).length
  const groups = [
    { id: 'done', name: 'Done', items: history, missing: false },
    ...areas
      .map((a) => ({
        id: a.id,
        name: nodes.find((n) => n.id === a.manager)?.name ?? a.name,
        items: entries.filter((e) => e.area === a && !history.includes(e)),
        missing: !a.manager
      }))
      .filter(
        (g) =>
          g.items.length ||
          !areas.some((a) => a.id === g.id && (a.checks.length || archived.has(a.manager ?? '')))
      )
  ]
  return (
    <>
      <div className="am-title">
        <ListChecks size={16} />
        <strong>Checklist</strong>
        <small>{remaining ? `${remaining} open` : 'All done'}</small>
      </div>
      <div className="am-list scrollbar-sleek">
        {groups.map(({ id, name, items, missing }, i) => {
          const past = id === 'done'
          const open = fold[id] ?? i === 1
          const searchable = past && items.length > 12
          const visible =
            searchable && query
              ? items.filter(({ item, owner, area }) =>
                  [
                    item.text,
                    item.why,
                    item.doneWhen,
                    item.progress,
                    item.proof,
                    item.files,
                    owner.name,
                    area.name,
                    date(item.completed)
                  ]
                    .join(' ')
                    .toLowerCase()
                    .includes(query.toLowerCase())
                )
              : items
          function renderTask(entry: (typeof entries)[number]) {
            const item = entry.item
            return (
              <Task
                key={item.id}
                {...entry}
                root={root}
                onTell={onTell}
                select={select}
                working={working(entry)}
                fresh={unread(item)}
                seen={() => {
                  const read = new Set(seen).add(item.id)
                  mark(read)
                  localStorage.setItem(cacheKey, [...read].join(','))
                }}
                filing={
                  !past && completed(entry) && !!item.completed && now - item.completed >= 599000
                }
              />
            )
          }
          return (
            <div key={id} className={past ? 'am-history-list' : undefined}>
              <Clipped>
                <Button
                  variant="ghost-inset"
                  className="am-area"
                  aria-expanded={open}
                  onClick={() => toggle({ ...fold, [id]: !open })}
                >
                  <ChevronRight />
                  <span className="am-box">
                    {past ? (
                      <Check />
                    ) : items.some(working) ? (
                      <Building />
                    ) : (
                      <span className="quiet">
                        <Building />
                      </span>
                    )}
                  </span>
                  <strong>{name}</strong>
                  {missing && <small>Manager not started</small>}
                  {past && count > 0 && <small className="am-new-tag">{count} new</small>}
                  <small>
                    {past ? items.length : items.filter((item) => !completed(item)).length}
                  </small>
                </Button>
              </Clipped>
              <Fold open={open}>
                {searchable && (
                  <Input
                    type="search"
                    aria-label="Search done tasks"
                    placeholder="Search done tasks"
                    value={query}
                    onChange={(e) => search(e.target.value)}
                  />
                )}
                {open &&
                  (past
                    ? Array.from(new Set(visible.map((e) => e.area))).map((area) => {
                        const key = `past:${area.id}`
                        const expanded = fold[key] ?? true
                        const group = visible.filter((e) => e.area === area)
                        const fresh = group.filter(({ item }) => unread(item)).length
                        return (
                          <div className="am-subgroup" key={area.id}>
                            <Button
                              variant="ghost-inset"
                              className="am-area"
                              aria-expanded={expanded}
                              onClick={() => toggle({ ...fold, [key]: !expanded })}
                            >
                              <ChevronRight />
                              <strong>{area.name}</strong>
                              {!expanded && fresh > 0 && (
                                <small className="am-new-tag">{fresh} new</small>
                              )}
                              <small>{group.length}</small>
                            </Button>
                            {expanded && group.map(renderTask)}
                          </div>
                        )
                      })
                    : visible.map(renderTask))}
              </Fold>
            </div>
          )
        })}
      </div>
    </>
  )
}
