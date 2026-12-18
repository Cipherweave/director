import type { observe } from './usage'
export type Frame = {
  type?: string
  event?: { type: string; delta?: { type: string; text?: string } }
  subtype?: string
  method?: string
  id?: number
  mcp_servers?: unknown
  session_id?: string
  request_id?: string
  request?: { tool_name?: string; input?: Record<string, unknown>; subtype?: string }
  params?: {
    name?: string
    status?: string
    delta?: string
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
