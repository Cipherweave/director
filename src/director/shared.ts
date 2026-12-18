import type { Preferences } from './preferences'
import type { Tab } from '../../design/agent-map/Tabs'
import { defaultRoles as defaults } from '../shared/agent-map/roles'
export { defaults }
export function installation(view: View) {
  return view.windows && !view.wsl
    ? {
        claude: 'winget install Anthropic.ClaudeCode',
        codex: 'winget install --id OpenAI.Codex -e'
      }
    : installCommands
}
const installCommands = {
  claude: 'curl -fsSL https://claude.ai/install.sh | bash',
  codex: 'curl -fsSL https://chatgpt.com/codex/install.sh | sh'
}
import type { AgentBoard, AgentNode } from '../shared/agent-map/types'
import type { Resources } from '../shared/agent-map/resources'
export type Program = 'claude' | 'codex'
export type Stored = { name: string; type: string; key: string }
export type Upload = { name: string; type: string; bytes: Uint8Array }
export function checkUploads(files: Upload[]) {
  if (
    files.length > 8 ||
    files.reduce((sum, f) => sum + f.bytes.byteLength, 0) > 20000000 ||
    files.some(
      (f) =>
        !(f.bytes instanceof Uint8Array) ||
        f.name.length > 255 ||
        (f.type.startsWith('image/') &&
          (!/^image\/(png|jpeg|webp|gif)$/.test(f.type) || f.bytes.length > 5000000))
    )
  ) {
    throw new Error('Choose up to 8 files, 20 MB total and 5 MB per image.')
  }
}
export type Chat = AgentNode & {
  agent: Program
  folder?: string
  interactive?: boolean
  screen?: string
  mapUnavailable?: boolean
  terminalIssue?: { reason: string; output: string; exitCode?: number }
  nativeCheck?: {
    program: string
    version: string
    command?: string
    firstHex?: string
    firstText?: string
    bytes: number
  }
  ready?: boolean
  outgoing?: { text: string; from: string; failed?: boolean }
  eventIds?: string[]
  transcriptCursor?: { session: string; bytes: number }
  conversation?: string
  connectors?: { name: string; status: string }[]
  restored?: boolean
  messages: {
    at?: number
    from: string
    text: string
    files?: Stored[]
    speed?: string
    tool?: boolean
    command?: string
    partial?: boolean
    toolId?: string
    result?: 'running' | 'done' | 'failed'
  }[]
  effort?: string
  wake?: { at: number; text: string; interval?: number; left?: number }
  context?: number
  reloadError?: string
  observed?: string
  slot?: number
  notes?: string[]
  computer?: Record<string, string>
  removed?: boolean
  alerts?: Record<string, number>
  writing?: boolean
  completedTurn?: boolean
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
  settings?: Preferences
  dataPath?: string
  screens?: string[]
  tabs?: Tab[]
  paused?: boolean
  active?: string
  terminal?: boolean
  recent?: string[]
  launchError?: string
  setupNotice?: string
  blocked?: string
  draft?: boolean
  preference?: { agent: Program; model: string; effort?: string }
  closedAt?: number
  board: Board
  selected?: string
  folder: string
  windowsLeft?: Resources['limits']
  quotas?: Partial<Record<Program, { busy?: boolean; error?: string; next?: number }>>
  available: Program[]
  windows?: boolean
  wsl?: boolean
  version?: string
  roles: typeof defaults
  theme: string
  unknownTheme?: boolean
  error?: string
  plan?: Plan
}
export const missingReading = 'No memory reading yet. You can start without it.'
export type Command = {
  files?: Upload[]
  bytes?: Uint8Array
  action: string
  run?: string
  settings?: Preferences
  edge?: string
  x?: number
  y?: number
  id?: string
  text?: string
  agent?: Program
  model?: string
  effort?: string
  name?: string
  force?: boolean
  roles?: typeof defaults
}
export type Sample = Resources & { diskChange?: string; miss: Record<string, number> }
export function modelLabel(id: string) {
  if (!id || id.startsWith('<')) {
    return 'Default'
  }
  return (
    id
      .replace(/^claude-/i, '')
      .replace(/-(\d{8})$/, '')
      .replace(/^(haiku|sonnet|opus|fable)-(\d+)-(\d+)$/i, '$1 $2.$3')
      .replace(
        /^gpt-(\d+(?:\.\d+)?)-([a-z].*)$/i,
        (_, version: string, suffix: string) => `GPT ${version} ${suffix.replaceAll('-', ' ')}`
      )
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
      outgoing: undefined,
      writing: undefined,
      screen: undefined,
      mapUnavailable: undefined,
      terminalIssue: undefined,
      nativeCheck: undefined,
      ready: undefined,
      connectors: undefined,
      messages: n.messages.map(({ text, from, at, tool, result, speed, files }) => ({
        text,
        speed,
        files,
        from,
        at,
        tool,
        result: result === 'running' ? undefined : result
      }))
    }))
  }
}
export function add(n: Chat, text: string, from = n.name) {
  n.messages.push({ text, from, at: Date.now() })
}

export type Choice = { id: string; label: string; efforts?: string[] }
export function efforts(id = '', agent?: Program) {
  if (/haiku-4-5|sonnet-4-5|opus-4-1|claude-3/i.test(id)) {
    return []
  }
  const basic = ['low', 'medium', 'high']
  if (/opus-4-5/i.test(id)) {
    return basic
  }
  return [...basic, 'xhigh', ...(agent === 'codex' ? [] : ['max'])]
}
export function effortFor(id: string, agent: Program, value?: string) {
  return value && efforts(id, agent).includes(value) ? value : undefined
}
export const known: Record<Program, Choice[]> = {
  claude: [
    'claude-haiku-5-5',
    'claude-sonnet-5-5',
    'claude-opus-5-5',
    'claude-fable-5-2',
    'claude-opus-4-7'
  ].map((id) => ({ id, label: modelLabel(id) })),
  codex: ['gpt-5.4', 'gpt-5.4-mini', 'gpt-6.1-terra', 'gpt-6.2-sol', 'gpt-6.3-astra'].map((id) => ({
    id,
    label: modelLabel(id)
  }))
}

export function modelError(agent: Program, id: string, choices: Choice[]) {
  if (!id || choices.some((c) => c.id === id)) {
    return ''
  }
  const pattern =
    agent === 'claude'
      ? /^claude-(?:haiku|opus|sonnet|fable)-(?:\d{1,2}-){0,2}\d{1,2}(?:-\d{8})?(?:\[1m\])?$/
      : /^(?:gpt-\d+(?:\.\d+)?|o\d+)(?:-[a-z0-9]+)*$/
  if (id.length > 96 || !pattern.test(id)) {
    return `Enter a valid ${agent === 'claude' ? 'Claude' : 'Codex'} model ID.`
  }
  if (choices.length && !choices.some((c) => c.id === id.replace(/-\d{8}$/, ''))) {
    return 'This program did not list that model. Choose a model from the list.'
  }
  return ''
}
