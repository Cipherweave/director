import { useEffect, useState } from 'react'
import { Check, ChevronRight } from 'lucide-react'
import { Button } from '@/components/ui/button'
import type { MapArea } from '@/../../shared/agent-map/types'
import {
  doneGroups,
  doneView,
  newestWords,
  parseOpen,
  timeWords,
  SHOWN,
  type DoneOpen
} from '@/../../shared/agent-map/done-list'
import { Fold } from './Fold'
import { Task } from './Task'
import { picked } from './press'

const KEY = 'director.doneOpen'
const stored = () => {
  try {
    return parseOpen(localStorage.getItem(KEY))
  } catch {
    return parseOpen(null)
  }
}
const hint = (i: any) =>
  [
    i.text,
    [
      i.detail?.agent && 'Done by ' + i.detail.agent,
      i.proof ? 'Checked: ' + i.proof : 'No check written down'
    ]
      .filter(Boolean)
      .join(' · ')
  ].join('\n')
/** Done, by subject: a closed row per subject, its items under it, newest first, day lines between. */
export function Done({
  areas,
  shown,
  onOpen,
  now
}: {
  areas: MapArea[]
  shown?: string
  onOpen: (item: any, x: number, y: number) => void
  now: number
}) {
  const [open, set] = useState<DoneOpen>(stored)
  const [read, see] = useState<Record<string, boolean>>({})
  const [settled, settle] = useState(open.done)
  useEffect(() => {
    try {
      localStorage.setItem(KEY, JSON.stringify(open))
    } catch {}
  }, [open])
  useEffect(() => {
    if (!open.done) {
      settle(false)
      return
    }
    const t = setTimeout(() => settle(true), 320)
    return () => clearTimeout(t)
  }, [open.done])
  const groups = doneGroups(
    areas.map((a) => ({
      id: a.id,
      name: a.name,
      checks: (a.checks as any[]).filter((c) => c.filed)
    }))
  )
  const fresh = (c: any) => c.fresh && !read[c.id],
    total = groups.reduce((n, g) => n + g.count, 0),
    news = groups.reduce((n, g) => n + g.items.filter(fresh).length, 0)
  if (!groups.length) return null
  const flip = (k: 'subjects' | 'all', id: string) =>
    set((o) => {
      const m = { ...o[k] }
      if (m[id]) delete m[id]
      else m[id] = true
      return { ...o, [k]: m }
    })
  return (
    <div className="am-history-list am-done" data-settled={settled}>
      <Button
        variant="ghost-inset"
        className="am-area"
        aria-expanded={open.done}
        onClick={(e) => !picked(e) && set((o) => ({ ...o, done: !o.done }))}
      >
        <ChevronRight />
        <span className="am-box">
          <Check strokeWidth={1.75} />
        </span>
        <strong>Done</strong>
        {news > 0 && (
          <span className="am-new-tag" key={'n' + news}>
            {news} new
          </span>
        )}
        <small key={total} className="am-tick">
          {total}
        </small>
      </Button>
      <Fold open={open.done}>
        {groups.map((g) => {
          const show = !!open.subjects[g.id],
            all = !!open.all[g.id],
            { days, hidden } = doneView(g, all, now),
            n = g.items.filter(fresh).length
          return (
            <section key={g.id} className="am-subject" data-open={show}>
              <Button
                variant="ghost-inset"
                className="am-area am-subject-head"
                aria-expanded={show}
                onClick={(e) => !picked(e) && flip('subjects', g.id)}
              >
                <ChevronRight />
                <strong title={g.name}>{g.name}</strong>
                {n > 0 && !show && <span className="am-new-tag">{n} new</span>}
                <small>
                  {g.count}
                  <span className="am-when"> · {newestWords(g.newest, now)}</span>
                </small>
              </Button>
              <Fold open={show}>
                <div className="am-subject-items">
                  {days.map((d) => (
                    <div key={d.key} role="group" aria-label={d.label}>
                      <div className="am-day">{d.label}</div>
                      {d.items.map((item) => (
                        <Task
                          key={item.id}
                          item={{ ...item, isNew: fresh(item), when: timeWords(item.at) }}
                          hint={hint(item)}
                          state="done"
                          open={shown === item.id}
                          onOpen={(it, x, y) => {
                            see((r) => ({ ...r, [it.id]: true }))
                            onOpen(it, x, y)
                          }}
                        />
                      ))}
                    </div>
                  ))}
                  {g.count > SHOWN && (
                    <Button
                      variant="ghost-inset"
                      className="am-more"
                      onClick={(e) => !picked(e) && flip('all', g.id)}
                    >
                      {all ? 'Show fewer' : `Show all ${g.count}`}
                    </Button>
                  )}
                </div>
              </Fold>
            </section>
          )
        })}
      </Fold>
    </div>
  )
}
