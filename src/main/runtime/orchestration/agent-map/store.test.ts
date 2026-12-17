import type { DispatchContextRow } from '../db/orchestration-records'
import { randomUUID } from 'node:crypto'
import { expect, it } from 'vitest'
import {
  createOrcaSessionId,
  formatOrcaSessionAddress
} from '../../../../shared/agent-session/identity/orca-session-address'
import {
  decideWorkerStartMode,
  resolveWorkerStartModeOnHost
} from '../../rpc/methods/orchestration/structured-workers/orchestration-worker-start-mode'
import { OrchestrationDb } from '../db/orchestration-db'
import { areas, checklist, startBoard } from './store'

it.each([
  ['claude', 'codex', 'claude'],
  ['codex', 'claude', 'codex']
] as const)(
  'keeps %s → %s → %s in one run and rejects deeper work atomically',
  async (director, manager, worker) => {
    const db = new OrchestrationDb(':memory:')
    try {
      const sessions = [0, 1, 2].map(() => createOrcaSessionId(randomUUID))
      const run = startBoard(db, {
        session: sessions[0],
        workspace: 'demo',
        agent: director,
        model: 'fixture',
        goal: 'Test launch',
        managerPrompt: director === 'claude' ? 'Check the clock.' : ''
      })
      expect(
        db.getCurrentRunForCoordinator({
          terminalHandle: null,
          paneKey: null,
          orcaSessionId: sessions[0]
        })?.id
      ).toBe(run)
      const add = (depth: number, agent: string, name: string) =>
        db.createStartingWorkerDispatch({
          creator: { kind: 'session', orcaSessionId: sessions[depth - 1] },
          taskRunId: run,
          taskSpec: 'Review',
          taskTitle: name,
          startOptions: { agent },
          maxDepth: 4
        })
      const recorded: DispatchContextRow[] = []
      for (const [depth, agent, name] of [
        [1, manager, 'Data'],
        [2, worker, 'Replay']
      ] as const) {
        const mode = decideWorkerStartMode({ params: { agent }, settings: {}, chatLineage: true })
        const route = await resolveWorkerStartModeOnHost(
          { getStructuredAgentSessionCreateSupport: async () => ({ supported: true }) },
          mode,
          { worktreeId: 'demo' },
          agent
        )
        expect(route.mode).toBe('structured')
        const { dispatch } = add(depth, agent, name)
        db.prepareStartingWorkerAuthority({
          dispatchId: dispatch.id,
          handle: formatOrcaSessionAddress(sessions[depth]),
          paneKey: null,
          processIncarnation: null,
          worktreeId: 'demo',
          effects: [],
          setupState: 'not_applicable'
        })
        db.markWorkerDispatchReady(dispatch.id)
        recorded.push(db.getDispatchContextById(dispatch.id)!)
      }
      const [parent, child] = recorded
      expect(db.getTask(parent.task_id)?.spec).toBe(
        director === 'claude' ? 'Check the clock.\n\nReview' : 'Review'
      )
      expect(db.getTask(child.task_id)?.spec).toBe('Review')
      expect(parent).toMatchObject({
        depth: 1,
        creator_orca_session_id: sessions[0],
        chat_lineage: 1
      })
      expect(child).toMatchObject({
        depth: 2,
        creator_dispatch_id: parent.id,
        assignee_orca_session_id: sessions[2]
      })
      expect(() => add(3, manager, 'Extra')).toThrow(/nest/)
      expect(
        db.db.prepare('SELECT count(*) AS n FROM tasks WHERE run_id=?').get(run)
      ).toMatchObject({ n: 2 })
      const [area] = checklist(db, run, parent.id, {
        action: 'add',
        area: 'Data',
        text: 'Verify prices',
        why: 'Compare clocks',
        doneWhen: 'Quotes ordered',
        assign: child.id
      })
      const id = area.checks[0].id
      checklist(db, run, child.id, { action: 'set', id, state: 'doing', revision: 0 })
      expect(() =>
        checklist(db, run, null, { action: 'set', id, state: 'done', revision: 0, proof: 'sample' })
      ).toThrow(/changed/)
      expect(() =>
        checklist(db, run, child.id, {
          action: 'add',
          area: 'Other',
          text: 'Cross area',
          why: 'Unauthorized',
          doneWhen: 'Forbidden'
        })
      ).toThrow()
      expect(areas(db, run)).toMatchObject([
        { name: 'Data', manager: parent.id, checks: [{ state: 'doing', revision: 1 }] }
      ])
      expect(() =>
        checklist(db, run, child.id, { action: 'set', id, state: 'done', revision: 1 })
      ).toThrow(/proof/)
      checklist(db, run, child.id, {
        action: 'set',
        id,
        state: 'done',
        revision: 1,
        proof: '24 timestamps match'
      })
      expect(areas(db, run)[0].checks[0]).toMatchObject({
        why: 'Compare clocks',
        doneWhen: 'Quotes ordered',
        proof: '24 timestamps match',
        state: 'done',
        revision: 2
      })
    } finally {
      db.close()
    }
  }
)
