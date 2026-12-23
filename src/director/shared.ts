import type { Owed } from './receipts'
import type { Plan } from './optimize-report'
import { unsentStart } from './queue'
import type { Health } from './health'
import type { Preferences } from './preferences'
import type { ShareState } from './remote-state'
import type { RemoteInfo } from './remote-guest'
import type { Tab } from '../../design/agent-map/Tabs'
import { defaultRoles as defaults, type Roles } from '../shared/agent-map/roles'
export { defaults }
import type { AgentBoard, AgentNode } from '../shared/agent-map/types'
import type { Resources } from '../shared/agent-map/resources'
export type Program = 'claude' | 'codex'
export type Stored = { name: string; type: string; key: string }
import type { Upload } from './uploads'
export { checkUploads } from './uploads'
export type { Upload } from './uploads'
export type Chat = AgentNode & {
  messagePreview?: string
  agent: Program
  folder?: string
  slot?: number
  startSide?: 'own' | 'ubuntu'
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
  outgoing?: { text: string; from: string; files?: Stored[]; failed?: boolean }
  /** Handed about its team, not yet shown by its own chat (receipts.ts). */
  owed?: Owed[]
  /** Those of its waiting news that a child sent: they wake it. */
  newsWakes?: string[]
  /** Since when each message to it waits, and what the map says once that is long. */
  waitingSince?: Record<string, number>
  undelivered?: string
  /** Messages sent while the session was mid turn: delivered, oldest first, at its next idle prompt. */
  queued?: { text: string; from: string; at: number; files?: Stored[]; held?: boolean }[]
  reported?: { model?: string; effort?: string }
  /** What this parent last read about each of its team: only changes are told again. */
  teamSeen?: Record<string, string>
  unstaffedSubjectsSeen?: string
  /** The last answer of its last finished turn, and which of its parents have read of it. */
  result?: {
    text: string
    at: number
    by?: string
    handed?: boolean
    seen?: string[]
    finishedAt?: number
    finishedSeen?: string[]
  }
  /** The answers before that one, oldest first: a newer answer takes none away from a parent. */
  answers?: NonNullable<Chat['result']>[]
  /** What the app itself has to say of it to its parent: it stopped, it was opened again. */
  event?: { text: string; at: number; seen?: string[] }
  /** Since when a question stands on its screen. */
  askedAt?: number
  /** Since when something waits that its parent is to be woken for. */
  newsSince?: number
  /** When the person last typed in its message box. */
  typedAt?: number
  /** The person chose exactly this older model: it does not move up with its family. */
  exact?: boolean
  /** What a manager was started to do, in full. */
  brief?: string
  /** Its first task, until its program has taken it (first-task.ts). */
  first?: { text: string; at: number; again?: boolean; told?: boolean }
  /** The open items it was told of, whether there was room for helpers then, and whether its parent heard. */
  openAsked?: { key: string; told?: boolean; room?: boolean }
  /** Its last turn ended on this, not on its work. */
  trouble?: string
  /** When its program last ended by itself and was opened again. */
  reopened?: number
  /** A helper's job: open until its result is handed in. When it was asked. */
  task?: {
    state: 'open' | 'handed in'
    at: number
    result?: string
    asked?: number
    item?: string
    /** Files it said it will change, or has changed, and since when; only reads when empty. */
    files?: { path: string; kind: 'planned' | 'changed'; at: number }[]
    reads?: boolean
    /** Its own copy of a git project: the folder, the branch, and what it was made from. */
    copy?: { folder: string; branch: string; from: string; at: number; joined?: number }
    /** A start that waits: for room, or for the files another agent has. */
    waits?: { for: 'room' | 'files'; who?: string; since: number }
    /** What it was started with, also while it waits: its task, the files it named, only reading. */
    wish?: { spec: string; text: string; from: string; files?: string; reads?: boolean }
  }
  /** Measured of it and everything it started: bytes now, the most so far, processor percent. */
  run?: { memory: number; high: number; cpu: number; at: number }
  eventIds?: string[]
  history?: { session: string; path: string; end: number }
  /** The program's own transcript of this conversation, as its signals name it. */
  transcript?: { session: string; path: string }
  /** Older boards folded resting managers away. */
  idleSince?: number
  away?: number
  news?: string[]
  reminder?: string
  /** A reload is under way: this is what it is doing now. */
  reloading?: string
  transcriptCursor?: { session: string; bytes: number }
  conversation?: string
  connectors?: { name: string; status: string }[]
  restored?: boolean
  /** Paused by the person: it stays paused until they continue it. */
  held?: boolean
  /** The app brings it back by itself: it waits for its turn, or its program is opening. */
  coming?: 'waits' | 'opens' | 'queued'
  /** The app lets it rest, short of memory or of its plan, and opens it again by itself. */
  rest?: { at: number; why: 'memory' | 'limits'; reset?: number; words: string }
  /** The app closed while it was in the middle of a turn. */
  cut?: boolean
  /** Its background commands that ended with its session, until it was told. */
  cutOff?: { name: string; command?: string }[]
  workingItem?: string
  messages: {
    at?: number
    from: string
    text: string
    files?: Stored[]
    speed?: string
    /** The transcript, or this app's own box, says that the person typed it. */
    typed?: boolean
    /** The app's own line for the person. */
    note?: boolean
    tool?: boolean
    command?: string
    partial?: boolean
    /** It grew while it was written, and its exact text has come since. Never saved. */
    grow?: { id: string; whole?: boolean }
    toolId?: string
    result?: 'running' | 'done' | 'failed'
    /** A step: what it is doing in words, the end of its output and when it ended. Never saved. */
    doing?: string
    output?: string
    ended?: number
    /** Read from a file: its place there, the same each time it is read. */
    key?: string
  }[]
  effort?: string
  /** When a background command last wrote something new. */
  heard?: number
  wake?: { at: number; text: string; interval?: number; left?: number }
  health?: Health
  /** Done / next / blockers, kept from its own reports; first thing a fresh session reads. */
  progress?: import('./progress-note').Progress
  context?: number
  reloadError?: string
  /** Reload was asked for while helpers were working: it runs once they have finished. */
  reloadWhenFree?: boolean | 'now'
  /** Reloads in a row that new work cancelled. */
  reloadTries?: number
  observed?: string
  deferred?: { text: string; returning: boolean; files: Stored[] }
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
export type HistoryPage = { messages: Chat['messages']; before: number }
/** Part of a sub agent's own transcript: words, steps, and how steps begun earlier ended. */
export type SubPage = {
  parts: SubPart[]
  task?: Chat['messages'][number]
  before: number
  /** Where the next reading goes on; none while there is nothing to read. */
  after?: number
}
export type SubPart =
  | Chat['messages'][number]
  | { ends: string; failed: boolean; output?: string; at?: number }
export type Board = Omit<AgentBoard, 'nodes'> & { nodes: Chat[] }
export type { Plan } from './optimize-report'
export type View = {
  settings?: Preferences
  dataPath?: string
  /** Windows: an Ubuntu is installed, so its programs can be offered. */
  ubuntu?: boolean
  screens?: string[]
  tabs?: Tab[]
  active?: string
  terminal?: boolean
  recent?: string[]
  launchError?: string
  setupNotice?: string
  /** Which installed program wrote this state: a different one means it was updated. */
  build?: string
  /** The go after a planned restart waits until then, or until the restart after it (go-hold.ts). */
  goHold?: { until: number; seen?: boolean }
  blocked?: string
  draft?: boolean
  preference?: { agent: Program; model: string; exact?: boolean; effort?: string }
  closedAt?: number
  /** A manager was told of room for more: the person is told once that the app does this. */
  pushed?: boolean
  board: Board
  selected?: string
  folder: string
  windowsLeft?: Resources['limits']
  quotas?: Partial<
    Record<Program, { busy?: boolean; error?: string; failed?: boolean; next?: number }>
  >
  available: Program[]
  windows?: boolean
  mac?: boolean
  wsl?: boolean
  version?: string
  roles: Roles
  theme: string
  unknownTheme?: boolean
  error?: string
  plan?: Plan
  /** Sharing of this Director with other computers, as its panel shows it. */
  share?: ShareState
  /** This tab shows a Director of another computer. */
  remote?: RemoteInfo
  /** Counts up when this window should size its terminals again. */
  fit?: number
}
export const missingReading = 'No memory reading yet. You can start without it.'
export type Command = {
  files?: Upload[]
  bytes?: Uint8Array
  action: string
  before?: number
  after?: number
  run?: string
  settings?: Preferences
  edge?: string
  x?: number
  y?: number
  id?: string
  text?: string
  /** For the right click menu: the link under the pointer, and whether one can paste there. */
  link?: string
  paste?: boolean
  agent?: Program
  model?: string
  /** Keep this older Opus or Sonnet instead of the newest one. */
  exact?: boolean
  /** The checklist items a helper is started for. */
  items?: string[]
  /** Of a helper that starts: what it will change, or that it only reads. */
  changes?: string
  reads?: boolean
  add?: string
  /** Set by Director only: the program came from the person's own helper or manager setting. */
  chosen?: boolean
  effort?: string
  name?: string
  force?: boolean
  /** Share although Windows Firewall seems to block it. */
  anyway?: boolean
  roles?: Roles
}
export type Sample = Resources & { diskChange?: string; miss: Record<string, number> }
export function saveBoard(board: Board) {
  return {
    ...board,
    nodes: board.nodes.map((n) => {
      const deferred = unsentStart(n)
      return {
        ...n,
        deferred,
        // A process still in the launch queue must rejoin admission after a restart.
        task:
          n.coming === 'queued' &&
          n.task?.state === 'open' &&
          n.task.wish &&
          !n.archived &&
          !n.removed &&
          !n.retired
            ? { ...n.task, waits: n.task.waits ?? { for: 'room' as const, since: n.start } }
            : n.task,
        pending: undefined,
        slot: undefined,
        startSide: undefined,
        reloadWhenFree: undefined,
        reloadTries: undefined,
        reloading: undefined,
        // The stretch it is working on now counts as worked time when the app closes.
        worked: (n.worked ?? 0) + (n.workingSince ? Math.max(0, Date.now() - n.workingSince) : 0),
        workingSince: undefined,
        // A message on its way in when the app closes waits for the next start: never lost.
        queued:
          n.outgoing && !deferred
            ? [{ ...n.outgoing, failed: undefined, at: Date.now() }, ...(n.queued ?? [])]
            : n.queued?.map((q) => ({ ...q, held: undefined })),
        outgoing: deferred ? n.outgoing : undefined,
        first: deferred ? n.first : undefined,
        writing: undefined,
        coming: undefined,
        screen: undefined,
        mapUnavailable: undefined,
        terminalIssue: undefined,
        nativeCheck: undefined,
        ready: undefined,
        typedAt: undefined,
        askedAt: undefined,
        newsSince: undefined,
        reading: undefined,
        connectors: undefined,
        messages: n.messages.map(({ text, from, at, tool, result, speed, files, typed, note }) => ({
          text,
          typed,
          note,
          speed,
          files,
          from,
          at,
          tool,
          result: result === 'running' ? undefined : result
        }))
      }
    })
  }
}
export function add(n: Chat, text: string, from = n.name) {
  n.messages.push({ text, from, at: Date.now(), ...(from === 'You' && { typed: true }) })
}
/** A line of the app itself for the person, in Chat as a quiet note. Nothing an agent reads. */
export function tell(n: Chat, text: string) {
  n.messages.push({ text, from: 'Director app', note: true, at: Date.now() })
}

export { efforts, effortFor, known, modelError, modelLabel } from './model-choices'
export type { Choice } from './model-choices'
