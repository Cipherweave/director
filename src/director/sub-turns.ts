// What a sub agent's own transcript says, as the words and steps its page shows. Pure.
import { activity } from './activity'
import { HAND_IN } from './observed'
import { programText } from './writer'
import type { Chat, SubPart } from './shared'

type Message = Chat['messages'][number]
type Data = Record<string, unknown>
const object = (v: unknown): Data => (v && typeof v === 'object' ? (v as Data) : {})
const list = (v: unknown) => (Array.isArray(v) ? v.map(object) : [])
const str = (v: unknown) => (typeof v === 'string' ? v : '')
const words = (v: unknown) =>
  typeof v === 'string'
    ? v
    : list(v)
        .map((p) => str(p.text))
        .filter(Boolean)
        .join('\n')
const time = (v: unknown) => Date.parse(str(v)) || undefined
const end = (text: string) => text.slice(-4000) || undefined

export type Names = { own: string; parent: string }
function does(tool: string, input: Data) {
  const { note, doing, command } = activity(tool, input)
  return { tool: true, text: note, doing, command: command.slice(0, 2000) }
}

/** One line of a Claude sub agent's transcript. */
export function claudeParts(line: string, key: string, names: Names): SubPart[] {
  const row = parse(line)
  if (row.isMeta || row.isCompactSummary || (row.type !== 'user' && row.type !== 'assistant')) {
    return []
  }
  const content = object(row.message).content
  const at = time(row.timestamp)
  const rows = typeof content === 'string' ? [{ type: 'text', text: content }] : list(content)
  return rows.flatMap((p: Data, i): SubPart[] => {
    const id = `${key}.${i}`
    if (p.type === 'text' && str(p.text).trim()) {
      const text = str(p.text)
      if (row.type === 'user' && programText(text)) {
        return []
      }
      return [{ key: id, at, from: row.type === 'user' ? names.parent : names.own, text }]
    }
    if (p.type === 'tool_use' && row.type === 'assistant') {
      const input = object(p.input)
      // The report it hands in is its last words.
      if (p.name === HAND_IN) {
        const text = str(input.message)
        return text.trim() ? [{ key: id, at, from: names.own, text }] : []
      }
      const step = does(str(p.name) || 'tool', input)
      return [{ key: id, at, from: names.own, ...step, toolId: str(p.id), result: 'running' }]
    }
    if (p.type === 'tool_result') {
      const output = end(words(p.content))
      return [{ ends: str(p.tool_use_id), failed: p.is_error === true, output, at }]
    }
    return []
  })
}

/** One line of a Codex sub agent's transcript: finished steps and words. Its task is encrypted. */
export function codexParts(line: string, key: string, names: Names, from = 0): SubPart[] {
  const row = parse(line)
  // A sub agent may begin with a copy of the conversation it came from.
  if (typeof row.ordinal === 'number' && row.ordinal < from) {
    return []
  }
  const p = object(row.payload)
  const at = time(row.timestamp)
  if (row.type === 'response_item' && p.type === 'message' && p.role === 'assistant') {
    const text = words(p.content)
    return text.trim() ? [{ key, at, from: names.own, text }] : []
  }
  if (row.type !== 'event_msg' || p.type !== 'item_completed') {
    return []
  }
  const item = object(p.item)
  const started = typeof p.started_at_ms === 'number' ? p.started_at_ms : at
  const done = (step: ReturnType<typeof does>, output?: string): SubPart[] => [
    {
      key,
      at: started,
      ended: at,
      from: names.own,
      ...step,
      output,
      result: item.status === 'failed' || item.status === 'declined' ? 'failed' : 'done'
    }
  ]
  if (item.type === 'CommandExecution') {
    const typed = Array.isArray(item.command) ? str(item.command.at(-1)) : str(item.command)
    const command = str(list(item.parsed_cmd)[0]?.cmd) || typed
    return done(does('Bash', { command }), end(str(item.aggregated_output)))
  }
  if (item.type === 'FileChange') {
    return done(does('fileChange', { path: Object.keys(object(item.changes)).join('\n') }))
  }
  if (item.type === 'ImageView') {
    return done(does('Read', { path: item.path }))
  }
  if (item.type === 'McpToolCall') {
    return done(does(`mcp__${str(item.server)}__${str(item.tool)}`, object(item.arguments)))
  }
  if (item.type === 'Extension' && item.kind === 'web.search') {
    const url = str(object(item.action).url)
    return done(url ? does('WebFetch', { url }) : does('webSearch', { query: item.query }))
  }
  return []
}

/** Where a Codex sub agent's own part begins, from the first line of its transcript. */
export function codexStart(line: string) {
  const from = object(parse(line).payload).subagent_history_start_ordinal
  return typeof from === 'number' ? from : 0
}

function parse(line: string): Data {
  try {
    return object(JSON.parse(line))
  } catch {
    return {}
  }
}

/** The page: its task first, every step with how it ended. A step cut off by its end has failed. */
export function joined(parts: SubPart[], task: Message | undefined, working: boolean): Message[] {
  const ends = new Map(parts.flatMap((p) => ('ends' in p ? [[p.ends, p] as const] : [])))
  const messages = parts.flatMap((p): Message[] => {
    if ('ends' in p) {
      return []
    }
    const found = p.toolId && p.result === 'running' ? ends.get(p.toolId) : undefined
    if (found) {
      const result = found.failed ? 'failed' : 'done'
      return [{ ...p, result, output: found.output, ended: found.at }]
    }
    return [p.result === 'running' && !working ? { ...p, result: 'failed' } : p]
  })
  return !task || messages[0]?.key === task.key ? messages : [task, ...messages]
}

/** With nothing to read: the task and the steps the app itself saw. */
export function knownTurns(n: Chat, parent: string): Message[] {
  const steps = n.steps ?? []
  const working = n.state === 'Working'
  return [
    { key: 'task', at: n.start, from: parent, text: n.name },
    ...steps.map((text, i): Message => {
      const last = i === steps.length - 1
      const result = last && working ? 'running' : last && n.state !== 'Done' ? 'failed' : 'done'
      return { key: `step ${i}`, from: n.name, text, tool: true, result }
    })
  ]
}
