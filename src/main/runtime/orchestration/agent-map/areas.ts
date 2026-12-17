import { z } from 'zod'
import type { OrchestrationDb } from '../db/orchestration-db'
import type { MapArea, MapCheck } from '../../../../shared/agent-map/types'
const areaRow = z.object({ id: z.string(), name: z.string(), manager: z.string().nullable() })
const itemRow = z.object({
  id: z.string(),
  area: z.string(),
  title: z.string(),
  state: z.enum(['open', 'doing', 'done']),
  assignee: z.string().nullable(),
  why: z.string().nullable(),
  doneWhen: z.string().nullable(),
  progress: z.string().nullable(),
  files: z.string().nullable(),
  proof: z.string().nullable(),
  created: z.number().nullable(),
  updated: z.number().nullable(),
  completed: z.number().nullable(),
  revision: z.number()
})
export function areas(db: OrchestrationDb, run: string): MapArea[] {
  const all = areaRow
    .array()
    .parse(
      db.db
        .prepare(
          'SELECT a.id,coalesce(t.task_title,a.name) AS name,a.manager FROM agent_areas a LEFT JOIN dispatch_contexts d ON d.id=a.manager LEFT JOIN tasks t ON t.id=d.task_id WHERE a.run=? ORDER BY a.rowid'
        )
        .all(run)
    )
  const items = itemRow
    .array()
    .parse(
      db.db
        .prepare(
          'SELECT c.*,n.* FROM agent_checks c LEFT JOIN agent_check_notes n ON n.item=c.id JOIN agent_areas a ON c.area=a.id WHERE a.run=? ORDER BY c.rowid'
        )
        .all(run)
    )
  const byArea = new Map<string, MapCheck[]>()
  for (const c of items) {
    const list = byArea.get(c.area) ?? []
    list.push({
      id: c.id,
      text: c.title,
      state: c.state,
      assignee: c.assignee ?? undefined,
      why: c.why ?? undefined,
      doneWhen: c.doneWhen ?? undefined,
      progress: c.progress ?? undefined,
      files: c.files ?? undefined,
      proof: c.proof ?? undefined,
      created: c.created ?? undefined,
      updated: c.updated ?? undefined,
      completed: c.completed ?? undefined,
      revision: c.revision
    })
    byArea.set(c.area, list)
  }
  return all.map((a) => ({ ...a, manager: a.manager ?? undefined, checks: byArea.get(a.id) ?? [] }))
}
