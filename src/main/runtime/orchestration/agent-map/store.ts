import { generateId } from '../db/generated-id'
import { randomUUID } from 'node:crypto'
import { z } from 'zod'
import type { OrchestrationDb } from '../db/orchestration-db'
import { areas } from './areas'
export { areas } from './areas'
import type { Change } from '../../../../shared/agent-map/params'
import { isOrcaSessionId } from '../../../../shared/agent-session/identity/orca-session-address'
import { defaultRoles } from '../../../../shared/agent-map/roles'

export const mapSchema = `
CREATE TABLE IF NOT EXISTS agent_boards (
 run TEXT PRIMARY KEY, session TEXT UNIQUE NOT NULL, workspace TEXT NOT NULL,
 agent TEXT NOT NULL, model TEXT NOT NULL, started INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS agent_manager_prompts (
 run TEXT PRIMARY KEY, prompt TEXT NOT NULL
);
CREATE TRIGGER IF NOT EXISTS agent_prompt_cleanup AFTER DELETE ON agent_boards BEGIN
 DELETE FROM agent_manager_prompts WHERE run=OLD.run;
END;
CREATE TABLE IF NOT EXISTS agent_areas (
 id TEXT PRIMARY KEY, run TEXT NOT NULL, name TEXT NOT NULL, manager TEXT UNIQUE,
 UNIQUE(run,name COLLATE NOCASE)
);
CREATE TABLE IF NOT EXISTS agent_checks (
 id TEXT PRIMARY KEY, area TEXT NOT NULL, title TEXT NOT NULL, state TEXT NOT NULL DEFAULT 'open',
 assignee TEXT,revision INTEGER NOT NULL DEFAULT 0, UNIQUE(area,title)
);
CREATE TABLE IF NOT EXISTS agent_check_notes (
 item TEXT PRIMARY KEY, why TEXT, doneWhen TEXT, progress TEXT, files TEXT, proof TEXT,
 created INTEGER, updated INTEGER, completed INTEGER
);
CREATE TRIGGER IF NOT EXISTS agent_note_cleanup AFTER DELETE ON agent_checks BEGIN
 DELETE FROM agent_check_notes WHERE item=OLD.id;
END;
CREATE TRIGGER IF NOT EXISTS agent_board_cleanup AFTER DELETE ON runs BEGIN
 DELETE FROM agent_checks WHERE area IN (SELECT id FROM agent_areas WHERE run=OLD.id);
 DELETE FROM agent_areas WHERE run=OLD.id;
 DELETE FROM agent_boards WHERE run=OLD.id;
END;`

const meta = z.object({
  run: z.string(),
  session: z.string(),
  workspace: z.string(),
  agent: z.string(),
  model: z.string(),
  started: z.number()
})
export function getBoard(db: OrchestrationDb, run: string) {
  return meta.parse(db.db.prepare('SELECT * FROM agent_boards WHERE run=?').get(run))
}
export function startBoard(
  db: OrchestrationDb,
  input: {
    session: string
    goal: string
    workspace: string
    agent: string
    model: string
    managerPrompt?: string
  }
) {
  const { session, goal, workspace, agent, model } = input
  if (!isOrcaSessionId(session)) {
    throw new Error('Invalid Director session')
  }
  const found = db.db.prepare('SELECT * FROM agent_boards WHERE session=?').get(session)
  if (found) {
    return meta.parse(found).run
  }
  const run = generateId('run')
  db.db.exec('BEGIN IMMEDIATE')
  try {
    db.insertRunRow(run, {
      objective: goal,
      coordinatorHandle: null,
      coordinatorPaneKey: null,
      coordinatorOrcaSessionId: session
    })
    db.db
      .prepare('INSERT INTO agent_boards VALUES (?,?,?,?,?,?)')
      .run(run, session, workspace, agent, model, Date.now())
    db.db
      .prepare('INSERT INTO agent_manager_prompts VALUES (?,?)')
      .run(run, input.managerPrompt ?? defaultRoles.manager)
    db.db.exec('COMMIT')
    return run
  } catch (e) {
    db.db.exec('ROLLBACK')
    throw e
  }
}
function areaId(db: OrchestrationDb, run: string, name: string) {
  db.db
    .prepare('INSERT INTO agent_areas(id,run,name) VALUES(?,?,?) ON CONFLICT DO NOTHING')
    .run(randomUUID(), run, name)
  return z
    .object({ id: z.string() })
    .parse(
      db.db
        .prepare('SELECT id FROM agent_areas WHERE run=? AND name=? COLLATE NOCASE')
        .get(run, name)
    ).id
}
export function mappedRun(db: OrchestrationDb, run: string) {
  return Boolean(db.db.prepare('SELECT 1 FROM agent_boards WHERE run=?').get(run))
}
export function bindRole(
  db: OrchestrationDb,
  run: string,
  id: string,
  task: string,
  parent: string | null,
  prior?: string
) {
  const row = db.getTask(task)
  if (!row) {
    return
  }
  if (prior) {
    db.db.prepare('UPDATE agent_areas SET manager=? WHERE run=? AND manager=?').run(id, run, prior)
    db.db
      .prepare(
        'UPDATE agent_checks SET assignee=? WHERE assignee=? AND area IN (SELECT id FROM agent_areas WHERE run=?)'
      )
      .run(id, prior, run)
  } else if (!parent) {
    const area = areaId(db, run, row.task_title?.trim() || row.display_name || task)
    const claimed = db.db
      .prepare('UPDATE agent_areas SET manager=? WHERE id=? AND manager IS NULL')
      .run(id, area)
    if (!claimed.changes) {
      throw new Error('This area already has a Manager. Reuse its dispatch.')
    }
  } else if (
    !db.db.prepare('SELECT 1 FROM agent_areas WHERE run=? AND manager=?').get(run, parent)
  ) {
    throw new Error('Only a Manager can start a worker in this run.')
  }
  if (parent) {
    return
  }
  const saved = db.db.prepare('SELECT prompt FROM agent_manager_prompts WHERE run=?').get(run)
  const prompt = saved ? z.object({ prompt: z.string() }).parse(saved).prompt : defaultRoles.manager
  if (prompt.trim() && !row.spec.startsWith(`${prompt}\n\n`)) {
    db.db.prepare('UPDATE tasks SET spec=? WHERE id=?').run(`${prompt}\n\n${row.spec}`, task)
  }
}
export function checklist(db: OrchestrationDb, run: string, actor: string | null, change: Change) {
  getBoard(db, run)
  if (change.action === 'list') {
    return areas(db, run)
  }
  db.db.exec('BEGIN IMMEDIATE')
  try {
    if (change.action === 'add') {
      const id = areaId(db, run, change.area)
      const area = areas(db, run).find((a) => a.id === id)
      if (!area || (actor && actor !== area.manager)) {
        throw new Error('Only the Director or area Manager can add checks.')
      }
      if (change.assign) {
        const assignee = db.getDispatchContextById(change.assign)
        if (
          !area.manager ||
          !assignee ||
          assignee.run_id !== run ||
          assignee.creator_dispatch_id !== area.manager
        ) {
          throw new Error('Choose a worker in this area.')
        }
      }
      const item = randomUUID()
      const inserted = db.db
        .prepare(
          'INSERT INTO agent_checks (id,area,title,assignee) VALUES (?,?,?,?) ON CONFLICT(area,title) DO NOTHING'
        )
        .run(item, id, change.text, change.assign ?? null)
      if (inserted.changes) {
        const now = Date.now()
        db.db
          .prepare(
            'INSERT INTO agent_check_notes(item,why,doneWhen,progress,files,created,updated) VALUES (?,?,?,?,?,?,?)'
          )
          .run(
            item,
            change.why,
            change.doneWhen,
            change.progress ?? null,
            change.files ?? null,
            now,
            now
          )
      }
    } else {
      const area = areas(db, run).find((a) => a.checks.some((c) => c.id === change.id))
      const check = area?.checks.find((c) => c.id === change.id)
      if (!area || !check || (actor && actor !== area.manager && actor !== check.assignee)) {
        throw new Error('Check unavailable for this agent.')
      }
      if (change.state === 'done' && !change.proof?.trim()) {
        throw new Error('Provide --proof with evidence or "dropped, asked by you".')
      }
      if (check.state === 'done') {
        throw new Error('This item is in Done. Add a follow up task.')
      }
      const result = db.db
        .prepare('UPDATE agent_checks SET state=?, revision=revision+1 WHERE id=? AND revision=?')
        .run(change.state, change.id, change.revision)
      if (!result.changes) {
        throw new Error('This check changed. Review it and try again.')
      }
      const now = Date.now()
      db.db
        .prepare(
          'INSERT INTO agent_check_notes(item,progress,files,proof,updated,completed) VALUES (?,?,?,?,?,?) ON CONFLICT(item) DO UPDATE SET progress=excluded.progress, files=excluded.files,proof=excluded.proof, updated=excluded.updated, completed=excluded.completed'
        )
        .run(
          change.id,
          change.progress ?? check.progress ?? null,
          change.files ?? check.files ?? null,
          change.state === 'done' ? (change.proof ?? null) : null,
          now,
          change.state === 'done' ? now : null
        )
    }
    db.db.exec('COMMIT')
  } catch (e) {
    db.db.exec('ROLLBACK')
    throw e
  }
  return areas(db, run)
}
