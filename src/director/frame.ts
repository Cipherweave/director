import type { Chat } from './shared'
import type { By } from './inbox'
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
  task_type?: string
  agent?: string
  parent_tool_use_id?: string
  summary?: string
  parent_task_id?: string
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
    turn?: { id?: string; status?: string }
    threadId?: string
    tokenUsage?: { last?: { totalTokens?: number }; modelContextWindow?: number }
  } & Parameters<typeof observe>[1]
  error?: { message: string }
  result?:
    | {
        approvalsReviewer?: string
        reasoningEffort?: string
        model?: string
        thread?: { id: string }
      }
    | string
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
  submitted?: boolean
  native?: Frame
  connectors?: Chat['connectors']
  reported?: Chat['reported']
  conversation?: string
  user?: string
  /** Typed in Terminal itself, so never the message on its way. */
  own?: boolean
  /** Claude's own queue showed it: its hook may still come. */
  early?: boolean
  /** While a chat is reloaded: the prompt exactly as the program says it got it. */
  received?: string
  /** A turn began with words the person did not type: another agent's, or the program's own. */
  woken?: boolean
  /** A command of the program itself ran: it is done and no turn came of it. */
  local?: boolean
  /** The last words of a turn that has just ended, from the program itself. */
  ended?: { answer?: string }
  /** Why a turn ended without its work: the plan's limit, a sign in. */
  trouble?: string
  /** A message that was typed but never went in, for the first or the second time. */
  lost?: 'once' | 'again'
  /** Something stands over Claude's input box, or it is free again. */
  covered?: boolean
  /** Messages were just handed to a working agent: the window shows them as sent. */
  handed?: boolean
  /** Messages of which nobody knows whether they arrived: who sent them is told. */
  unsure?: { text: string; by?: By }[]
  /** The program began an empty conversation of its own (/clear). */
  cleared?: boolean
  compacted?: boolean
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
  /** What the program asks before it starts, in plain words for the person. */
  asks?: string
  rejected?: boolean
  /** The terminal host died at once with nothing shown: the start may be tried once more. */
  restart?: boolean
  delta?: string
  stepCommand?: string
  /** Claude's terminal: the delta is all that can be shown so far of this one message. */
  grow?: { id: string; final: boolean }
  toolId?: string
  finished?: string
  failed?: boolean
  beforeTool?: string
  say?: string
  note?: string
  /** What a step is doing, in words for the line above the composer. */
  doing?: string
  command?: string
  /** The end of a finished step's output. */
  output?: string
  effort?: string
  tasks?: number
  done?: boolean
  failure?: string
  /** With a failure: the connection broke without a word, or the program was killed. */
  gone?: 'silent' | 'killed'
  question?: string
  answer?: (ok: boolean) => void
  context?: number
  model?: string
}
