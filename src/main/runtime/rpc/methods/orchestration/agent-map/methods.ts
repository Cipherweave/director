import { resources } from '../../../../../memory/map-resources'
import { z } from 'zod'
import {
  ChecklistParams,
  MapStartParams,
  MapReadParams
} from '../../../../../../shared/agent-map/params'
import type { AgentBoard, AgentNode } from '../../../../../../shared/agent-map/types'
import { latestLiveAgentStatusRowsByPaneKey } from '../../../../../../shared/agent-status/live-agent-status-rows'
import { chatPaneKey } from '../../../../../../shared/agent-session/view/chat-pane-address'
import { areas, checklist, getBoard, startBoard } from '../../../../orchestration/agent-map/store'
import { isPersonRpcCaller } from '../../../callers/rpc-caller-identity'
import {
  defineOrchestrationMethod,
  type OrchestrationAccessRuleInput
} from '../access/orchestration-method-access'
import { coordinatedRunAccess, taskUpdateAccess } from '../access/run-access-rules'
import { readDispatchWorkers } from '../worker/session-workers-method'
import type { RpcContext } from '../../../core'

function desktop(ctx: RpcContext) {
  if (!isPersonRpcCaller(ctx)) {
    throw new Error('Open Agents in Orca.')
  }
  return ctx.runtime.getOrchestrationDb()
}
function checkAccess(input: OrchestrationAccessRuleInput<z.infer<typeof ChecklistParams>>) {
  if (isPersonRpcCaller(input.ctx)) {
    if (input.params.change.action !== 'list') {
      throw new Error('Only agents can update the checklist.')
    }
    if (!input.params.run) {
      throw new Error('Select a run')
    }
    return { run: input.params.run, actor: null }
  }
  if (input.ctx.plugin) {
    throw new Error('Open Agents in Orca.')
  }
  try {
    const access = taskUpdateAccess({
      ...input,
      params: { run: input.params.run, note: 'checklist' }
    })
    if (access.kind === 'note') {
      return { run: access.dispatch.run_id, actor: access.dispatch.id }
    }
  } catch (error) {
    if (input.ctx.orchestrationCaller?.kind === 'peer') {
      throw error
    }
  }
  return { run: coordinatedRunAccess(input).run.id, actor: null }
}
const dispatchRow = z.object({
  id: z.string(),
  parent: z.string().nullable(),
  model: z.string().nullable(),
  session: z.string().nullable()
})
export async function readBoard(ctx: RpcContext, run: string): Promise<AgentBoard> {
  const db = desktop(ctx)
  const root = getBoard(db, run)
  const records = dispatchRow.array().parse(
    db.db
      .prepare(`SELECT d.id,d.creator_dispatch_id AS parent,d.assignee_orca_session_id AS session,
 CASE WHEN json_valid(w.start_options) THEN json_extract(w.start_options,'$.launch.effective.model') END AS model
 FROM dispatch_contexts d JOIN worker_dispatches w ON w.dispatch_id=d.id WHERE d.run_id=? ORDER BY d.rowid LIMIT 500`)
      .all(run)
  )
  const workers = await readDispatchWorkers(
    ctx.runtime,
    records.map((r) => r.id),
    { lostTerminalsEnded: true }
  )
  const resolved = new Map(workers.map((w) => [w.dispatchId, w]))
  const live = latestLiveAgentStatusRowsByPaneKey(ctx.runtime.getAgentStatusSnapshotFn?.() ?? [])
  const nodes: AgentNode[] = []
  function add(n: AgentNode) {
    const pane = n.session ? chatPaneKey(n.session) : n.pane
    const row = pane ? live.get(pane) : undefined
    if (
      row &&
      (!row.orchestration?.dispatchId || row.orchestration.dispatchId === n.id) &&
      !n.end
    ) {
      n.pane = pane
      n.model = row.model || n.model
      if (row.toolName) {
        n.line = [row.toolName, row.toolInput].filter(Boolean).join(' ').slice(0, 180)
      }
      if (row.state === 'waiting' || row.state === 'blocked') {
        if (
          row.interactivePrompt ||
          row.promptInteractionKey ||
          (row.structuredHost && row.state === 'waiting')
        ) {
          n.state = 'Waiting for you'
          n.since = row.stateStartedAt
        } else {
          n.state = 'Waiting'
        }
      } else if (row.state === 'working') {
        n.state = 'Working'
      } else if (row.state === 'done') {
        n.state = 'Idle'
      }
    }
    if (row?.state === 'waiting' || row?.state === 'blocked' || row?.state === 'working') {
      n.question = true
    }
    nodes.push(n)
    if (!row || n.end || n.remote) {
      return
    }
    const helpers =
      row.children?.flatMap((h) =>
        h.kind === 'agent' && h.providerId
          ? [
              {
                id: h.providerId,
                agentType: h.name || h.agentType,
                description: h.lastMessage || h.description,
                model: h.model,
                state: h.state,
                startedAt: h.firstObservedAt
              }
            ]
          : []
      ) ??
      row.subagents ??
      []
    for (const h of helpers) {
      nodes.push({
        ...n,
        id: `${n.id}:helper:${h.id}`,
        parent: n.parent && n.parent !== root.session ? n.parent : n.id,
        helper: h.id,
        name: h.agentType || 'Helper',
        model: h.model || n.model,
        line: h.description || 'View only',
        state:
          h.state === 'working'
            ? 'Working'
            : h.state === 'done'
              ? 'Done'
              : h.state === 'idle'
                ? 'Idle'
                : h.state === 'unverifiable'
                  ? 'Connection lost'
                  : 'Waiting',
        start: h.startedAt
      })
    }
  }
  add({
    id: root.session,
    parent: null,
    name: 'Director',
    agent: root.agent,
    model: root.model,
    line: db.getRun(run)?.objective ?? '',
    start: root.started,
    session: root.session,
    workspace: root.workspace,
    state: 'Idle'
  })
  for (const r of records) {
    const w = resolved.get(r.id)
    if (!w) {
      continue
    }
    add({
      id: r.id,
      parent: r.parent ?? root.session,
      name: w.title,
      agent: w.agent ?? 'unknown',
      model: r.model ?? '',
      session: w.chatSessionId ?? r.session ?? undefined,
      pane: w.paneKey ?? undefined,
      workspace: w.worktreeId ?? undefined,
      remote: w.hostEnvironmentId,
      line: w.summary || w.progressNote || w.title,
      start: w.startedAt,
      end: w.settledAt ?? undefined,
      question: Boolean(w.pendingQuestion),
      state:
        w.state === 'completed'
          ? 'Done'
          : w.state === 'failed'
            ? 'Failed'
            : w.state === 'stopped'
              ? 'Stopped'
              : w.state === 'unverifiable'
                ? 'Connection lost'
                : w.pendingQuestion
                  ? 'Waiting'
                  : w.activity === 'done'
                    ? 'Idle'
                    : 'Working'
    })
  }
  return { nodes, run, areas: areas(db, run) }
}
export const AGENT_MAP_METHODS = [
  defineOrchestrationMethod({
    name: 'orchestration.resources',
    permission: 'workspace',
    share: 'not-shared',
    params: z.strictObject({}),
    access: { kind: 'reads', targets: {} },
    handler: (_, ctx) => resources(ctx.runtime)
  }),
  defineOrchestrationMethod({
    name: 'orchestration.agentMap',
    permission: 'workspace',
    share: 'not-shared',
    params: MapReadParams,
    access: { kind: 'reads', targets: { run: 'run' } },
    handler: (params, ctx) => readBoard(ctx, params.run)
  }),
  defineOrchestrationMethod({
    name: 'orchestration.agentMapStart',
    permission: 'workspace',
    share: 'not-shared',
    params: MapStartParams,
    access: { kind: 'writes', targets: { session: 'session' } },
    handler: (params, ctx) => startBoard(desktop(ctx), params)
  }),
  defineOrchestrationMethod({
    name: 'orchestration.checklist',
    permission: 'workspace',
    share: 'not-shared',
    params: ChecklistParams,
    access: {
      kind: 'writes',
      targets: { run: 'run' },
      caller: 'callerTerminalHandle',
      rule: checkAccess
    },
    handler: (params, ctx, grant) =>
      checklist(ctx.runtime.getOrchestrationDb(), grant.run, grant.actor, params.change)
  })
]
