import type { Chat, View } from './shared'
import type { Frame } from './frame'
import { makeChat } from './workers'
import { step } from './activity'
import { observedWork } from './usage'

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
  if (view.selected === n.id) {
    view.selected = n.parent ?? view.board.nodes[0]?.id
  }
  setTimeout(() => {
    n.archived = true
    n.retired = false
    update()
  }, 580)
}
export function releaseChildren(view: View, n: Chat, update: () => void) {
  for (const x of view.board.nodes) {
    if (x.parent === n.id && x.observed && !x.archived) {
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
  const own = (key: string) => board.nodes.find((x) => x.parent === node.id && x.observed === key)
  function task(key: string, name: string, status: string, detail: string, model = '', alias = '') {
    if (!key) {
      return
    }
    let x = own(key) || (alias ? own(alias) : undefined)
    if (!x) {
      if (ended.test(status)) {
        return
      }
      x = makeChat(step(name) || 'Background task', node.agent, model, node)
      x.helper = 'Provider'
      x.observed = key
      x.state = 'Working'
      x.line = step(detail) || 'Working'
      board.nodes.push(x)
      observedWork.add(x.id)
    }
    if (x.retired || x.archived) {
      return
    }
    if (alias && key !== alias) {
      x.observed = key
    }
    if (model) {
      x.model = model
    }
    if (detail) {
      x.line = step(detail)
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
    let area = board.areas.find((x) => x.id === id)
    if (!area) {
      if (!rows.length) {
        return
      }
      area = { name: node.name, manager: node.id, id, checks: [] }
      board.areas.push(area)
    }
    const previous = area.checks
    if (replace) {
      area.checks = []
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
        created: old?.created ?? at,
        completed: state === 'done' ? (old?.completed ?? at) : undefined,
        revision: old?.revision ?? 0
      })
    })
  }
  if (frame.type === 'system' && frame.subtype?.startsWith('task_')) {
    const id = str(f.task_id)
    const alias = str(f.tool_use_id)
    task(
      id || alias,
      str(f.description) || str(f.task_type),
      str(f.status),
      str(f.summary) || str(f.description),
      str(f.model),
      alias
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
      if (
        ['Task', 'Agent', 'SubagentHandback'].includes(part.name ?? '') ||
        input.run_in_background
      ) {
        const name =
          str(input.name) || str(input.description) || str(input.subagent_type) || part.name || ''
        task(part.id ?? '', name, 'running', str(input.description) || name, str(input.model))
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
      const x = own(key)
      if (!x) {
        continue
      }
      const alias = str(result.backgroundTaskId) || str(result.taskId) || str(result.agentId)
      if (result.isAsync || result.backgroundTaskId || result.status === 'async_launched') {
        if (alias) {
          x.observed = alias
        }
      } else if (!result.taskId) {
        task(key, '', part.is_error ? 'failed' : 'done', '')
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
        str(entry.nickname) || str(item.agentNickname) || str(item.prompt) || 'Agent',
        status,
        str(entry.message) || str(item.prompt),
        str(entry.model) || str(item.model)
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
export function claudeContext() {
  let tokens: number | undefined
  let model = ''
  return (f: Frame) => {
    if (f.type === 'assistant' && f.message?.usage) {
      const u = object(f.message.usage)
      model = f.message.model ?? ''
      tokens =
        Number(u.input_tokens) +
        Number(u.cache_creation_input_tokens ?? 0) +
        Number(u.cache_read_input_tokens ?? 0) +
        Number(u.output_tokens ?? 0)
    }
    const usage = object(object(f).modelUsage)
    const max = Number(
      object(
        usage[model] ?? (Object.keys(usage).length === 1 ? Object.values(usage)[0] : undefined)
      ).contextWindow
    )
    if (max > 0 && tokens != null && Number.isFinite(tokens) && tokens >= 0) {
      return Math.min(100, Math.round((tokens * 100) / max))
    }
    return undefined
  }
}
