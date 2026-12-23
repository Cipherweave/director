import { newestListed } from '../shared/agent-map/newest-model'
import { useState } from 'react'
import { Check, ChevronDown, ChevronRight } from 'lucide-react'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { Input } from '@/components/ui/input'
import type { Choice } from './shared'

type Row = Choice & { group?: string; older?: boolean; hint?: string }
export function Picker({
  label,
  value,
  rows,
  choose,
  blank = false,
  filter = false
}: {
  label: string
  value: string
  rows: Row[]
  choose: (id: string) => void
  blank?: boolean
  filter?: boolean
}) {
  const [open, toggle] = useState(false)
  const [query, set] = useState('')
  const [all, expand] = useState(false)
  const current = rows.find((x) => x.id === value)
  const groups = [...new Set(rows.map((x) => x.group).filter(Boolean))]
  const [chosen, select] = useState<string>()
  const active = chosen ?? current?.group ?? groups[0]
  const matches = rows
    .filter((x) => !x.group || x.group === active)
    .filter((x) => [x.label, x.group, x.id].join(' ').toLowerCase().includes(query.toLowerCase()))
  const visible = matches
    .filter((x) => x.id !== 'other')
    .filter((x) => !x.older || all || query || x === current)
  return (
    <Popover
      open={open}
      onOpenChange={(v) => {
        toggle(v)
        select(undefined)
        set('')
        expand(false)
      }}
    >
      <PopoverTrigger asChild>
        <button
          type="button"
          className="choice"
          aria-label={label}
          title={blank ? label : current?.label}
        >
          <span>{blank ? '' : current?.label || label}</span>
          <ChevronDown size={12} />
        </button>
      </PopoverTrigger>
      <PopoverContent
        side="top"
        align="start"
        collisionPadding={12}
        aria-label={label}
        className={filter ? 'director-menu models' : 'director-menu choices'}
      >
        {groups.length > 1 && (
          <div className="programs">
            {groups.map((x) => (
              <button
                key={x}
                type="button"
                aria-pressed={x === active}
                onClick={() => {
                  select(x)
                  expand(false)
                  set('')
                }}
              >
                {x}
              </button>
            ))}
          </div>
        )}
        {filter && (
          <Input
            placeholder="Filter models"
            aria-label="Filter models"
            value={query}
            onChange={(e) => set(e.target.value)}
          />
        )}
        <div className="options scrollbar-sleek">
          {visible.map((x) => (
            <div key={x.id}>
              <button
                type="button"
                aria-pressed={x.id === value}
                title={x.label}
                onClick={() => {
                  toggle(false)
                  set('')
                  expand(false)
                  choose(x.id)
                }}
              >
                <span>{x.label}</span>
                {x.hint && <small>{x.hint}</small>}
                {x.id === value && <Check size={16} />}
              </button>
            </div>
          ))}
          {!visible.length && <small>No matching models</small>}
          {all && matches.some((x) => x.id === 'other') && (
            <div>
              <button
                type="button"
                onClick={() => {
                  toggle(false)
                  expand(false)
                  set('')
                  choose('other')
                }}
              >
                Type a model id…
              </button>
            </div>
          )}
          {!all && matches.length > visible.length && (
            <button type="button" onClick={() => expand(true)}>
              More models <ChevronRight size={14} />
            </button>
          )}
        </div>
      </PopoverContent>
    </Popover>
  )
}

export function modelRows(agent: string, list: Choice[], prefix = '') {
  const names = newestListed(list.map((x) => x.id))
  const group = agent === 'claude' ? 'Claude' : 'OpenAI'
  const seen = new Set<string>()
  const result: Row[] = []
  for (const x of list) {
    if (agent === 'claude' && /^(?:fable|opus|sonnet|haiku)$/i.test(x.label)) {
      continue
    }
    if (seen.has(x.id)) {
      continue
    }
    seen.add(x.id)
    const older = agent === 'claude' ? !names.includes(x.id) : result.length >= 5
    result.push({ ...x, id: prefix + x.id, group, older })
  }
  if (agent === 'claude') {
    const place = (row: Row) => (names.indexOf(row.id.slice(prefix.length)) + 5) % 5
    result.sort((a, b) => place(a) - place(b))
  }
  return [...result, { id: prefix, label: `${group} default`, group, older: true }]
}
