import { defaultRoles as defaults } from '../shared/agent-map/roles'
export { defaults }
import type { AgentBoard, AgentNode } from '../shared/agent-map/types'
import type { Resources } from '../shared/agent-map/resources'
export type Program = 'claude' | 'codex'
export type Chat = AgentNode & {
  agent: Program
  messages: { from: string; text: string }[]
  depth: number
  swapped?: number
  spent?: number
  pending?: string
}
export type Board = Omit<AgentBoard, 'nodes'> & { nodes: Chat[] }
export type Plan = {
  eligible: string[]
  before?: Resources
  step: string
  id: string
  ready: boolean
  done?: boolean
}
export type View = {
  board: Board
  folder: string
  available: Program[]
  roles: typeof defaults
  theme: string
  unknownTheme?: boolean
  error?: string
  plan?: Plan
}
export type Command = {
  action: string
  id?: string
  text?: string
  agent?: Program
  model?: string
  roles?: typeof defaults
}
export type Sample = Resources & { miss: Record<string, number> }
export function modelLabel(id: string) {
  return (
    id
      .replace(/^claude-/i, '')
      .replace(/-(\d{8})$/, '')
      .replace(/^(haiku|sonnet|opus)-(\d+)-(\d+)$/i, '$1 $2.$3')
      .replace(/^gpt-/, 'GPT ')
      .replace(/^./, (c) => c.toUpperCase()) || 'Default'
  )
}
export function add(n: Chat, text: string, from = n.name) {
  n.messages.push({ text, from })
}
