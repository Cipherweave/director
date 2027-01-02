import { createInterface } from 'node:readline'
import { open, realpath } from 'node:fs/promises'
import { basename, join, sep } from 'node:path'
import { guestHome, terminalHome, windows, portable } from './runtime'
import { ubuntuShare } from './ubuntu'
import type { Chat } from './shared'
import type { Running } from './earlier-chat'
import { observe } from './usage'
import type { Event } from './provider'
import { toolStart } from './activity'

export type Hook = {
  hook_event_name: string
  /** When its helper program began: Claude's hooks run beside its work and may arrive in any order. */
  at?: number[]
  session_id: string
  event_id?: string
  /** Claude only: Remote Control is on in this chat. */
  phone?: boolean
  turn_id?: string
  tool_use_id?: string
  tool_name?: string
  transcript_path?: string
  last_assistant_message?: string
  /** Only when those words were too long for the hook: how many bytes they are. */
  answer_bytes?: number
  mcp_servers?: unknown
  rate_limits?: Partial<
    Record<'five_hour' | 'seven_day', { used_percentage: number; resets_at: number }>
  >
  /** Stop only, of Claude: the programs and timers that go on after the turn. */
  running?: Running[]
  prompt?: string
  prompt_omitted?: boolean
  /** Its words were too long for the hook, and they are another agent's or the app's. */
  prompt_other?: boolean
  agent_id?: string
  agent_type?: string
  source?: string
  model?: string
  tool_input?: Record<string, unknown>
  /** The end of a command's output, capped by the helper; shown in its Chat row only. */
  tool_output?: string
  context?: number
  notification_type?: string
  /** StopFailure only: rate_limit, authentication_failed, billing_error. */
  error?: string
  /** MessageDisplay only: the next whole lines of an answer that is being written. */
  message_id?: string
  index?: number
  final?: boolean
  delta?: string
  cut?: boolean
}
export { register, signal } from './hook-channel'

export function basePath(claude: boolean, guest: boolean) {
  const variable = claude ? 'CLAUDE_CONFIG_DIR' : 'CODEX_HOME'
  const home = guest ? ubuntuShare(guestHome() ?? '/home') : terminalHome
  const override = !guest && process.env[portable ? variable : `DIRECTOR_MAP_TERMINAL_${variable}`]
  return join(
    override || join(home, claude ? '.claude' : '.codex'),
    claude ? 'projects' : 'sessions'
  )
}

// Only follow the provider's session-specific transcript, never scan a profile.
export async function transcriptPath(
  node: Chat,
  folder: string,
  f: Pick<Hook, 'session_id' | 'transcript_path'>
) {
  if (!f.transcript_path) {
    return
  }
  const claude = node.agent === 'claude'
  const guest = windows && folder.startsWith('/')
  const file = guest ? ubuntuShare(f.transcript_path) : f.transcript_path
  const expected = `${f.session_id}.jsonl`
  const name = basename(file)
  if (claude ? name !== expected : !name.startsWith('rollout-') || !name.endsWith(`-${expected}`)) {
    return
  }
  const base = await realpath(basePath(claude, guest))
  const path = await realpath(file)
  if (!path.startsWith(base + sep) || basename(path) !== name) {
    return
  }
  return path
}

export async function restoreHistory(node: Chat, folder: string, f: Hook) {
  if (
    node.agent !== 'claude' ||
    node.swapped ||
    node.history ||
    node.messages.some((m) => m.from === 'You')
  ) {
    return
  }
  const path = await transcriptPath(node, folder, f)
  if (!path || !f.transcript_path) {
    return
  }
  const handle = await open(path, 'r')
  try {
    const stat = await handle.stat()
    if (stat.isFile()) {
      node.history = { session: f.session_id, path: f.transcript_path, end: stat.size }
      node.transcriptCursor = { session: f.session_id, bytes: stat.size }
    }
  } finally {
    await handle.close()
  }
}

/** A message of another agent: Claude puts words of its own around it. */
const fromPeer = (row: { origin?: { kind?: string } }) => row.origin?.kind === 'peer'
/** This user row is one of these messages. */
export const ofTurn = (row: { origin?: { kind?: string } }, said: string, submitted: string[]) =>
  submitted.includes(said) || (fromPeer(row) && submitted.some((s) => said.includes(s)))
/** Claude's own side note, not a message for it. */
export const sideNote = (row: { isMeta?: boolean; origin?: { kind?: string } }) =>
  !!row.isMeta && !fromPeer(row)

/** The model of the newest reply in this end of a transcript, if that reply is from this run. */
const LEVEL = /^(?:low|medium|high|xhigh|max)$/
export function replyModel(tail: string, since: number) {
  const rows = tail.split('\n')
  // The first piece may be the cut off end of a longer row.
  for (let i = rows.length - 1; i > 0; i--) {
    if (!/"type"\s*:\s*"assistant"/.test(rows[i])) {
      continue
    }
    let row
    try {
      row = JSON.parse(rows[i])
    } catch {
      continue
    }
    const model = row?.message?.model
    // Side conversations (sub agents) and the program's own filler rows say nothing about it.
    if (row?.isSidechain || typeof model !== 'string' || !/^claude-[a-z0-9.-]+$/i.test(model)) {
      continue
    }
    if (!(Date.parse(row.timestamp) >= since)) {
      return
    }
    return { model, ...(LEVEL.test(row.effort) && { effort: row.effort as string }) }
  }
}

/** The model, and its thinking level, that wrote the newest reply since `since`, from the session's own transcript. */
export async function lastModel(node: Chat, folder: string, f: Hook, since: number) {
  if (node.agent !== 'claude') {
    return
  }
  const path = await transcriptPath(node, folder, f)
  if (!path) {
    return
  }
  const handle = await open(path, 'r')
  try {
    const { size } = await handle.stat()
    const length = Math.min(size, 262144)
    const { buffer } = await handle.read(Buffer.alloc(length), 0, length, size - length)
    return replyModel(buffer.toString('utf8'), since)
  } finally {
    await handle.close()
  }
}

export async function transcript(node: Chat, folder: string, f: Hook, submitted: string[] = []) {
  if (!submitted.length) {
    return
  }
  const claude = node.agent === 'claude'
  const path = await transcriptPath(node, folder, f)
  if (!path) {
    return
  }
  const handle = await open(path, 'r')
  try {
    const stat = await handle.stat()
    if (!stat.isFile()) {
      return
    }
    const cursor = node.transcriptCursor
    const from = cursor?.session === f.session_id ? cursor.bytes : 0
    if (from >= stat.size) {
      return
    }
    const lines = createInterface({
      input: handle.createReadStream({ start: from, end: stat.size - 1, autoClose: false }),
      crlfDelay: Infinity
    })
    const reply: { text: string; beforeTool?: string }[] = []
    function before(id?: string) {
      if (!id) {
        return
      }
      for (let i = reply.length - 1; i >= 0 && !reply[i].beforeTool; i--) {
        reply[i].beforeTool = id
      }
    }
    let matched = false
    for await (const line of lines) {
      if (!line) {
        continue
      }
      let row
      try {
        row = JSON.parse(line)
      } catch {
        continue
      }
      if ((row.sessionId && row.sessionId !== f.session_id) || row.isSidechain) {
        continue
      }
      const content = row.message?.content
      const userText = Array.isArray(content)
        ? content
            .filter((p) => p.type === 'text')
            .map((p) => p.text)
            .join('\n')
        : content
      if (claude && row.type === 'user' && typeof userText === 'string' && userText) {
        matched = ofTurn(row, userText, submitted)
        reply.length = 0
      }
      if (claude && row.type === 'assistant' && Array.isArray(row.message?.content)) {
        for (const part of row.message.content) {
          if (part.type === 'text' && typeof part.text === 'string' && part.text.trim()) {
            reply.push({ text: part.text })
          }
          if (part.type === 'tool_use') {
            before(part.id)
          }
        }
      }
      if (!claude && row.type === 'event_msg') {
        const p = row.payload
        if (p?.type === 'user_message') {
          matched = submitted.includes(p.message)
          reply.length = 0
        }
        if (p?.type === 'agent_message') {
          if (typeof p.message === 'string' && p.message.trim()) {
            reply.push({ text: p.message })
          }
        }
        if (matched && p?.type === 'token_count') {
          const total = p.info?.model_context_window
          const used = p.info?.last_token_usage?.total_tokens
          if (Number.isFinite(total) && total > 0 && Number.isFinite(used) && used >= 0) {
            node.context = Math.min(100, Math.round((100 * used) / total))
          }
        }
        if (matched && p?.type === 'token_count' && p.rate_limits) {
          const window = (w: typeof p.rate_limits.primary) =>
            w && {
              windowDurationMins: w.window_minutes,
              usedPercent: w.used_percent,
              resetsAt: w.resets_at
            }
          observe('codex', {
            rateLimits: {
              primary: window(p.rate_limits.primary),
              secondary: window(p.rate_limits.secondary)
            }
          })
        }
      }
    }
    if (matched && reply.length) {
      node.transcriptCursor = { session: f.session_id, bytes: stat.size }
      return reply
    }
  } finally {
    await handle.close()
  }
}
export function remember(node: Chat, f: Hook) {
  const key =
    f.event_id ||
    f.tool_use_id ||
    (['Stop', 'UserPromptSubmit'].includes(f.hook_event_name) ? f.turn_id : undefined)
  if (!key) {
    return true
  }
  const id = [f.session_id, f.hook_event_name, key].join('/')
  if (node.eventIds?.includes(id)) {
    return false
  }
  node.eventIds = [...(node.eventIds ?? []).slice(-999), id]
  return true
}
export function tool(f: Hook): Event {
  const name = f.tool_name || 'Tool'
  if (f.hook_event_name === 'PreToolUse') {
    // One title for the map and the Chat row ("Edit program.ts"); the command or file under it.
    return toolStart(name, f.tool_input, f.tool_use_id)
  }
  return {
    finished: f.tool_use_id || name,
    failed: f.hook_event_name === 'PostToolUseFailure',
    output: typeof f.tool_output === 'string' ? f.tool_output.slice(-4000) : undefined
  }
}

/** What a program's notice asks of the person; every other notice is a status report. */
export const ASKS = new Set([
  'permission_prompt',
  'elicitation_dialog',
  'elicitation_url_dialog',
  'agent_needs_input'
])

/** The last words of a turn, when its transcript does not hold them yet. */
export function unseenWords(f: Hook, reply?: { text: string }[]) {
  const last = f.last_assistant_message
  const same = (text: string) => text.trim() === last?.trim()
  return last?.trim() &&
    !reply?.some((p) => same(p.text)) &&
    !same(reply?.map((p) => p.text).join('\n') ?? '')
    ? last
    : undefined
}
