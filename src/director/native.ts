import type { Chat, View } from './shared'
import { sessionHelpers } from './reload-wait'
import { observedParent, observedWithin } from './observed-parent'
import type { Frame } from './frame'
import { makeChat } from './workers'
import { observedWork } from './usage'
import { attachManager, resolveModel, sameName } from '../shared/agent-map/layers'
import { activity, step } from './activity'
import { joinRow } from './item-given'
import { backOnBoard, waitsForOld } from './old-rows'
import { HAND_IN, taskTitle, UNNAMED } from './observed'

type Data = Record<string, unknown>
const object = (v: unknown): Data => (v && typeof v === 'object' ? (v as Data) : {})
const str = (v: unknown) => (typeof v === 'string' ? v : '')
const list = (v: unknown) => (Array.isArray(v) ? v.map(object) : [])
const ended = /^(?:completed|done|failed|errored|stopped|shutdown|cancelled|closed|interrupted)$/i

export function retire(view: View, n: Chat, update: () => void) {
  if (n.retired || n.archived) {
    return
  }
  observedWork.delete(n.id)
  n.retired = true
  n.end = Date.now()
  // The page of a sub agent stays open for who is reading it.
  if (view.selected === n.id && n.helper !== 'Provider') {
    view.selected = n.parent ?? view.board.nodes[0]?.id
  }
  setTimeout(() => {
    // Talked to again meanwhile.
    if (!n.retired) {
      return
    }
    n.archived = true
    n.retired = false
    update()
  }, 580)
}
export function releaseChildren(view: View, n: Chat, update: () => void, nodes = view.board.nodes) {
  for (const x of sessionHelpers(nodes, n)) {
    if (!x.archived) {
      x.state = 'Stopped'
      retire(view, x, update)
    }
  }
}

export function nativeEvents(node: Chat, view: View, frame: Frame, update: () => void) {
  const board = view.board
  const f = object(frame)
  const p = object(f.params)
  const item = object(p.item)
  // A row this session reported: its own helper, or a helper of one of its helpers.
  const within = (x: Chat) => observedWithin(board.nodes, x, node)
  const own = (key: string) =>
    key
      ? (board.nodes.find((x) => x.observed === key && within(x)) ?? backOnBoard(board, node, key))
      : undefined
  // kind: a sub agent of the same program, another AI program it started, or a plain process.
  function task(
    key: string,
    name: string,
    status: string,
    detail: string,
    model = '',
    alias = '',
    under = '',
    kind: 'agent' | 'worker' | 'process' = frame.method?.startsWith('process/') ||
    item.type === 'commandExecution'
      ? 'process'
      : 'agent',
    agent?: Chat['agent'],
    seen: { command?: string; output?: string } = {}
  ) {
    if (!key) {
      return
    }
    // First the one it lives under: of two that come back the upper one stands before the other.
    const above = own(under)
    let x = own(key) || (alias ? own(alias) : undefined)
    if (!x) {
      const { session } = node
      const again = () => {
        // Its session is over: nobody would tell of its end any more.
        if (
          node.session === session &&
          !node.retired &&
          !node.archived &&
          node.state !== 'Paused'
        ) {
          task(key, name, status, detail, model, alias, under, kind, agent, seen)
          update()
        }
      }
      if (waitsForOld(board, again, frame.subtype === 'task_progress')) {
        return
      }
    }
    if (!x) {
      if (ended.test(status)) {
        return
      }
      const host = above ?? node
      // A sub agent that names no model runs the model of whoever started it. Another program
      // or a plain process does not: with no model named, the row shows none.
      const inherited = host.reported?.model || host.model
      x = makeChat(
        step(name) || (kind === 'agent' ? UNNAMED : 'Background task'),
        agent ?? node.agent,
        kind === 'agent' ? resolveModel(model, inherited) : model,
        host
      )
      x.helper = kind === 'agent' ? 'Provider' : kind === 'worker' ? 'Worker' : 'Process'
      x.observed = key
      x.transcript = kind === 'agent' ? node.transcript : undefined
      x.state = 'Working'
      x.line = step(detail) || 'Working'
      board.nodes.push(x)
      // A plain command is no agent: it is on no row.
      if (kind !== 'process') {
        joinRow(board, host, x)
      }
      if (x.depth === 1 && kind === 'agent') {
        attachManager(board.areas, board.nodes, x)
      }
      observedWork.add(x.id)
    }
    if (x.retired || x.archived) {
      if (frame.subtype !== 'task_started' || ended.test(status)) {
        return
      }
      // Its starter talks to it again: the same agent works on.
      x.retired = x.archived = false
      x.state = 'Working'
      x.end = undefined
      observedWork.add(x.id)
    }
    observedParent(board.nodes, x, own(under))
    if (
      kind === 'agent' &&
      name &&
      name !== UNNAMED &&
      (x.name === UNNAMED || frame.subtype === 'task_started')
    ) {
      x.name = step(name)
    }
    if (alias && key !== alias) {
      x.observed = key
    }
    if (model && !/^inherit$/i.test(model)) {
      x.model = kind === 'agent' ? resolveModel(model, x.model) : model
    }
    if (detail) {
      x.line = step(detail)
      if (kind === 'agent' && x.line !== 'Starting' && x.line !== x.steps?.at(-1)) {
        x.steps = [...(x.steps ?? []).slice(-99), x.line]
      }
    }
    x.command = seen.command || x.command
    if (seen.output && seen.output !== x.output) {
      x.output = seen.output
      x.heard = Date.now()
    }
    if (ended.test(status)) {
      x.state = /completed|done/i.test(status)
        ? 'Done'
        : /failed|errored/i.test(status)
          ? 'Failed'
          : 'Stopped'
      retire(view, x, update)
    }
  }
  function todos(rows: Data[], replace = true) {
    const id = `todos-${node.id}`
    // The program's own list goes under the section this agent already manages (same name),
    // never into a second section of that name.
    let area =
      board.areas.find((x) => x.id === id) ??
      board.areas.find((x) => x.manager === node.id && sameName(x.name, node.name))
    if (!area) {
      if (!rows.length) {
        return
      }
      area = { name: node.name, manager: node.id, id, checks: [] }
      board.areas.push(area)
    }
    const mine = (x: { id: string }) => x.id.startsWith(`${id}-`)
    const previous = area.checks.filter(mine)
    if (replace) {
      area.checks = area.checks.filter((x) => !mine(x))
    }
    rows.forEach((row, i) => {
      const key = str(row.id) || str(row.taskId) || String(i)
      const uid = `${id}-${key}`
      const old = previous.find((x) => x.id === uid)
      const text = str(row.content) || str(row.step) || str(row.subject) || old?.text
      if (!text) {
        return
      }
      const state =
        row.status === 'completed'
          ? 'done'
          : /in_progress|inProgress/.test(str(row.status))
            ? 'doing'
            : 'open'
      if (!replace) {
        area.checks = area.checks.filter((x) => x.id !== uid)
      }
      if (row.status === 'deleted') {
        return
      }
      const at = Date.now()
      area.checks.push({
        id: uid,
        text,
        state,
        assignee: node.id,
        started: old?.started ?? (state === 'doing' ? at : undefined),
        created: old?.created ?? at,
        completed: state === 'done' ? (old?.completed ?? at) : undefined,
        revision: old?.revision ?? 0
      })
    })
  }
  if (frame.type === 'system' && frame.subtype?.startsWith('task_')) {
    const id = str(f.task_id)
    const alias = str(f.tool_use_id)
    const type = str(f.task_type)
    const kind =
      type === 'worker' ? 'worker' : /bash|shell|process|command/i.test(type) ? 'process' : 'agent'
    task(
      id || alias,
      str(f.description),
      str(f.status),
      str(f.summary),
      str(f.model),
      alias,
      str(f.parent_task_id),
      kind,
      f.agent === 'claude' || f.agent === 'codex' ? f.agent : undefined,
      { command: str(f.command), output: str(f.output) }
    )
  }
  if (frame.type === 'assistant') {
    for (const part of frame.message?.content ?? []) {
      const input = part.input ?? {}
      if (part.type !== 'tool_use') {
        continue
      }
      if (part.name === 'TodoWrite' && Array.isArray(input.todos)) {
        todos(list(input.todos))
      }
      if (part.name === 'TaskUpdate' && input.taskId) {
        todos([input], false)
      }
      const inside = str(f.parent_tool_use_id)
      if (part.name === HAND_IN) {
        task(inside, '', 'completed', '')
        continue
      }
      if (inside && own(inside)) {
        // A step taken inside a sub agent is what that row is doing now.
        task(inside, '', 'running', activity(part.name ?? 'tool', input).note)
      }
      const helper = ['Task', 'Agent'].includes(part.name ?? '')
      if (helper || input.run_in_background) {
        // A sub agent is named by the task it was given, never by its type.
        const name = helper ? taskTitle(input) : str(input.description) || str(input.name)
        task(
          part.id ?? '',
          name,
          'running',
          helper ? 'Starting' : str(input.command) || name,
          str(input.model),
          '',
          inside,
          helper ? 'agent' : 'process'
        )
      }
    }
  }
  if (frame.type === 'user') {
    const result = object(f.tool_use_result)
    for (const part of frame.message?.content ?? []) {
      const key = part.tool_use_id
      if (!key) {
        continue
      }
      const t = object(result.task)
      if (Array.isArray(result.tasks)) {
        todos(list(result.tasks))
      }
      if (t.id && t.subject) {
        todos([t], false)
      }
      const alias = str(result.backgroundTaskId) || str(result.taskId) || str(result.agentId)
      const on = !!(result.isAsync || result.backgroundTaskId || result.status === 'async_launched')
      const status = on || result.taskId ? '' : part.is_error ? 'failed' : 'done'
      const heard = () => {
        const x = own(key)
        if (x && on && alias) {
          x.observed = alias
        }
        if (x && status) {
          task(key, '', status, '')
        }
        return x
      }
      if (!heard()) {
        // Its start may be waiting: then this comes after it.
        waitsForOld(board, heard)
      }
    }
  }
  if (frame.method === 'turn/plan/updated' && Array.isArray(p.plan)) {
    todos(list(p.plan))
  }
  if (item.type === 'collabAgentToolCall') {
    const states = object(item.agentsStates)
    const ids = Array.isArray(item.receiverThreadIds) ? item.receiverThreadIds.map(str) : []
    for (const id of new Set([...ids, ...Object.keys(states)])) {
      const entry = object(states[id])
      const status =
        item.tool === 'closeAgent' && frame.method === 'item/completed'
          ? 'closed'
          : str(entry.status)
      task(
        id,
        str(item.taskName).replaceAll('_', ' ') ||
          str(item.prompt) ||
          str(entry.nickname) ||
          str(item.agentNickname),
        status,
        str(entry.message) || str(item.prompt),
        str(entry.model) || str(item.model),
        '',
        str(item.senderThreadId)
      )
    }
  }
  if (
    frame.method === 'process/started' ||
    frame.method === 'process/exited' ||
    (item.type === 'commandExecution' && item.processId && item.background)
  ) {
    task(
      str(p.processId) || str(item.processId),
      'Background process',
      frame.method?.endsWith('exited') || frame.method === 'item/completed' ? 'done' : 'running',
      str(p.command) || str(item.command)
    )
  }
}
