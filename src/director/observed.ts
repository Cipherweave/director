// Turns what the program itself reports (sub agent hooks, processes it started) into the
// synthetic task frames that `nativeEvents` already turns into helper rows. Read only.
import type { Frame } from './frame'
import type { Hook } from './program-events'
import { activity, step } from './activity'

const str = (v: unknown) => (typeof v === 'string' ? v : '')
export const AGENT_TOOLS = new Set([
  'Agent',
  'Task',
  'spawn_agent',
  'spawnAgent',
  'collaboration.spawn_agent'
])
/** The tool a sub agent hands its final report in with: the end of its work, not a step of it. */
export const HAND_IN = 'SubagentHandback'
export const UNNAMED = 'Starting'

const taskLabel = (value: string) => step(value.replaceAll('_', ' '))

export function taskTitle(input: Record<string, unknown>) {
  return taskLabel(
    str(input.description).trim() ||
      str(input.task) ||
      str(input.task_name) ||
      str(input.name) ||
      str(input.message) ||
      str(input.prompt)
  )
}

type Pending = { type: string; name: string; model: string; by: string; id: string }

/** Sub agents: PreToolUse(Agent) carries the description, SubagentStart only the type. */
export function subagents() {
  const pending: Pending[] = []
  const names = new Map<string, string>()
  const frame = (
    subtype: string,
    id: string,
    status: string,
    name: string,
    line: string,
    model = '',
    by = ''
  ) =>
    ({
      type: 'system',
      subtype,
      task_id: id,
      task_type: 'agent',
      status,
      description: name,
      summary: line,
      model: /^inherit$/i.test(model) ? '' : model,
      parent_task_id: by
    }) as Frame
  return {
    unnamed: (id: string) => !names.has(id) || names.get(id) === UNNAMED,
    /** Remember a launched sub agent's description until its SubagentStart arrives. */
    note(f: Hook) {
      if (f.hook_event_name !== 'PreToolUse' || !AGENT_TOOLS.has(f.tool_name ?? '')) {
        return
      }
      const input = f.tool_input ?? {}
      pending.push({
        type: str(input.subagent_type) || str(input.agent_type) || 'general-purpose',
        name: taskTitle(input),
        model: str(input.model),
        by: f.agent_id ?? '',
        id: f.tool_use_id ?? ''
      })
      pending.splice(0, Math.max(0, pending.length - 32))
    },
    start(f: Hook, identity?: { task: string; parent: string }) {
      if (!f.agent_id) {
        return
      }
      const type = f.agent_type || 'general-purpose'
      const title = taskLabel(identity?.task ?? '')
      let i = pending.findIndex((p) => (title ? p.name === title : p.type === type))
      if (!title && i < 0 && pending.length === 1) {
        i = 0
      }
      const [p] = i >= 0 ? pending.splice(i, 1) : []
      // One it talks to again keeps the name of its task.
      const name = title || p?.name || names.get(f.agent_id) || UNNAMED
      names.set(f.agent_id, name)
      return {
        ...frame(
          'task_started',
          f.agent_id,
          'running',
          name,
          'Starting',
          f.model || p?.model || '',
          identity?.parent || p?.by
        ),
        tool_use_id: p?.id
      }
    },
    /** A tool used inside a sub agent becomes that row's current step, in plain words. */
    step(f: Hook) {
      if (!f.agent_id || f.hook_event_name !== 'PreToolUse') {
        return
      }
      const name = names.get(f.agent_id) || UNNAMED
      // Its own stop may never be told: a row that waited for it stood on the map as working for hours.
      if (f.tool_name === HAND_IN) {
        return frame('task_notification', f.agent_id, 'completed', name, '')
      }
      const { note } = activity(f.tool_name || 'tool', f.tool_input ?? {})
      const title = name === UNNAMED ? note : name
      names.set(f.agent_id, title)
      return frame('task_progress', f.agent_id, 'running', title, note, f.model)
    },
    stop(f: Hook) {
      if (!f.agent_id) {
        return
      }
      const name = names.get(f.agent_id) || UNNAMED
      return frame('task_notification', f.agent_id, 'completed', name, '')
    }
  }
}

const SHELL_TOOLS = /bash|shell|exec|command|terminal/i
/** Counts the shell tool calls in flight, from the program's own tool hooks. */
export function shellCalls() {
  const open = new Set<string>()
  return {
    note(f: Hook) {
      const name = f.hook_event_name
      if (name === 'Stop' || name === 'UserPromptSubmit' || name === 'SessionStart') {
        open.clear()
      } else if (SHELL_TOOLS.test(f.tool_name ?? '')) {
        const id = f.tool_use_id || f.tool_name || ''
        if (name === 'PreToolUse') {
          open.add(id)
        } else if (name.startsWith('PostToolUse')) {
          open.delete(id)
        }
      }
    },
    quiet: () => open.size === 0
  }
}
