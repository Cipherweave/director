import { defaultRoles as defaults } from '../shared/agent-map/roles'
export { defaults }
export const installCommands = {
  claude: 'curl -fsSL https://claude.ai/install.sh | bash',
  codex: 'npm install -g @openai/codex'
}
import type { AgentBoard, AgentNode } from '../shared/agent-map/types'
import type { Resources } from '../shared/agent-map/resources'
export type Program = 'claude' | 'codex'
export type Chat = AgentNode & {
  agent: Program
  messages: { from: string; text: string; command?: string }[]
  effort?: string
  wake?: { at: number; text: string }
  context?: number
  notes?: string[]
  computer?: Record<string, string>
  removed?: boolean
  alerts?: Record<string, number>
  tasks?: number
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
  effort?: string
  name?: string
  force?: boolean
  roles?: typeof defaults
}
export type Sample = Resources & { miss: Record<string, number> }
export function modelLabel(id: string) {
  return (
    id
      .replace(/^claude-/i, '')
      .replace(/-(\d{8})$/, '')
      .replace(/^(haiku|sonnet|opus|fable)-(\d+)-(\d+)$/i, '$1 $2.$3')
      .replace(/^gpt-/, 'GPT ')
      .replace(/^(GPT \d+)-(\d+)/, '$1.$2')
      .replace(/^./, (c) => c.toUpperCase()) || 'Default'
  )
}
export function saveBoard(board: Board) {
  return {
    ...board,
    nodes: board.nodes.map((n) => ({
      ...n,
      pending: undefined,
      messages: n.messages.map(({ text, from }) => ({ text, from }))
    }))
  }
}
export function add(n: Chat, text: string, from = n.name) {
  n.messages.push({ text, from })
}
