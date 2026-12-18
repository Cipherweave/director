import type { Chat } from './shared'
import type { observe } from './usage'
export type Frame = {
  type?: string
  event?: { type: string; delta?: { type: string; text?: string } }
  subtype?: string
  method?: string
  id?: number
  mcp_servers?: unknown
  session_id?: string
  task_id?: string
  description?: string
  status?: string
  request_id?: string
  request?: { tool_name?: string; input?: Record<string, unknown>; subtype?: string }
  params?: {
    name?: string
    status?: string
    delta?: string
    plan?: unknown
    item?: {
      id?: string
      status?: string
      exitCode?: number
      type?: string
      text?: string
      command?: string
      commandActions?: { type: string; name?: string; query?: string }[]
      changes?: { path: string }[]
      query?: string
    }
    command?: string
    turn?: { status?: string }
    tokenUsage?: { last?: { totalTokens?: number }; modelContextWindow?: number }
  } & Parameters<typeof observe>[1]
  error?: { message: string }
  result?: { reasoningEffort?: string; model?: string; thread?: { id: string } } | string
  is_error?: boolean
  model?: string
  message?: {
    model?: string
    usage?: { input_tokens: number }
    content?: {
      id?: string
      tool_use_id?: string
      is_error?: boolean
      type: string
      text?: string
      name?: string
      input?: Record<string, unknown>
    }[]
  }
} & Parameters<typeof observe>[1]

export type Event = {
  native?: Frame
  connectors?: Chat['connectors']
  conversation?: string
  user?: string
  screenState?:
    | 'timeout'
    | 'opening'
    | 'sending'
    | 'unsent'
    | 'busy'
    | 'ready'
    | 'waiting'
    | 'missing'
    | 'blocked'
    | 'idle'
  rejected?: boolean
  delta?: string
  toolId?: string
  finished?: string
  failed?: boolean
  beforeTool?: string
  say?: string
  note?: string
  command?: string
  effort?: string
  tasks?: number
  done?: boolean
  failure?: string
  question?: string
  answer?: (ok: boolean) => void
  context?: number
  model?: string
}
