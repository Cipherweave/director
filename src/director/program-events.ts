import { createInterface } from 'node:readline'
import { open, realpath } from 'node:fs/promises'
import { basename, join, sep } from 'node:path'
import { guestHome, terminalHome, windows, portable } from './runtime'
import { ubuntuShare } from './ubuntu'
import type { Chat } from './shared'
import { observe } from './usage'
import type { Event } from './provider'

export type Hook = {
  hook_event_name: string
  session_id: string
  event_id?: string
  turn_id?: string
  tool_use_id?: string
  tool_name?: string
  transcript_path?: string
  last_assistant_message?: string
  mcp_servers?: unknown
  prompt?: string
  agent_id?: string
  agent_type?: string
  source?: string
  model?: string
  tool_input?: Record<string, unknown>
  context?: number
  notification_type?: string
}
const channels = new Map<string, (f: Hook) => Promise<string | void>>()
export function register(token: string, read: (f: Hook) => Promise<string | void>) {
  let pending: Promise<string | void> = Promise.resolve()
  channels.set(token, (frame) => {
    pending = pending.then(() => read(frame)).catch(() => undefined)
    return pending
  })
  return () => channels.delete(token)
}
export async function signal(token: string | undefined, raw: string) {
  const channel = token && channels.get(token)
  if (!channel) {
    throw new Error('Session ended.')
  }
  const frame = JSON.parse(raw)
  if (!/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(frame.session_id)) {
    return
  }
  const note = await channel(frame)
  if (note) {
    return { hookSpecificOutput: { hookEventName: 'SessionStart', additionalContext: note } }
  }
}

function basePath(claude: boolean, guest: boolean) {
  const variable = claude ? 'CLAUDE_CONFIG_DIR' : 'CODEX_HOME'
  const home = guest ? ubuntuShare(guestHome() ?? '/home') : terminalHome
  const override = !guest && process.env[portable ? variable : `ORCA_MAP_TERMINAL_${variable}`]
  return join(
    override || join(home, claude ? '.claude' : '.codex'),
    claude ? 'projects' : 'sessions'
  )
}

// Only follow the provider's session-specific transcript, never scan a profile.
export async function transcript(node: Chat, folder: string, f: Hook, submitted?: string) {
  if (!f.transcript_path || !submitted) {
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
      if (row.sessionId && row.sessionId !== f.session_id) {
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
        matched = userText === submitted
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
          matched = p.message === submitted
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
    return { note: `Using ${name}`, toolId: f.tool_use_id, command: name }
  }
  return { finished: f.tool_use_id || name, failed: f.hook_event_name === 'PostToolUseFailure' }
}
