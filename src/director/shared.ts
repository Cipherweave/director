import type { ChecklistInbox } from './checklist-messages'
import { job } from './job-marks'
import { isSettled } from './settled'
import type { Place } from './unread'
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
import type { Tell } from '../shared/agent-map/keeper'
import type { Computer } from '../shared/agent-map/resources'
export type Program = 'claude' | 'codex'
export type Stored = { name: string; type: string; key: string }
import type { Upload } from './uploads'
export { checkUploads } from './uploads'
export type { Upload } from './uploads'
export type Chat = AgentNode & {
  messagePreview?: string
  /** In the window only, for an agent that is not open: the command it sits in, when that waits. */
  waitStep?: { text: string; at?: number; waits: boolean }
  agent: Program
  folder?: string
  keeper?: Tell
  manualStart?: boolean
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
  /** The name its running program was started with: a new one counts from the next start on. */
  address?: string
  /** Fingerprints of the words its programs got, newest last: its heavy steps carry one of them. */
  callers?: string[]
  outgoing?: {
    text: string
    from: string
    files?: Stored[]
    failed?: boolean
    /** What stands in the terminal, where that is not just the text. */
    words?: string
    at?: number
    /** Where it was typed: its row stands behind that. */
    in?: Place
    fact?: true
  }
  /** Taken in by Claude and not read yet, as far as its saved chat showed (unread.ts). */
  unread?: (NonNullable<Chat['queued']>[number] & { prompt: string; early?: boolean })[]
  /** Something stands over its input box in the terminal: nothing can be typed. */
  covered?: boolean
  /** Messages sent while the session was mid turn: delivered, oldest first, at its next idle prompt. */
  queued?: {
    text: string
    from: string
    at: number
    files?: Stored[]
    held?: boolean
    /** What was typed, where that is not just the text: typed again just so. */
    words?: string
    /**
     * Left from before the program or the app ended: it never went out, or nobody knows. Only the
     * person sends it, with its button.
     */
    stays?: 'unsent' | 'unsure'
    /** The app's own line of fact for any chat (fact-line.ts), not a reminder for a manager. */
    fact?: true
  }[]
  reported?: { model?: string; effort?: string }
  /** The last answer of its last finished turn, and which of its parents have read of it. */
  result?: {
    text: string
    at: number
    by?: string
    handed?: boolean
    seen?: string[]
    finishedAt?: number
  }
  /** The answers before that one, oldest first: a newer answer takes none away from a parent. */
  answers?: NonNullable<Chat['result']>[]
  /** Since when a question stands on its screen. */
  askedAt?: number
  /** When the person last typed in its message box. */
  typedAt?: number
  draftPending?: boolean
  /** The person chose exactly this older model: it does not move up with its family. */
  exact?: boolean
  /** What a manager was started to do, in full. */
  brief?: string
  /** Its first task, until its program has taken it (workers.ts). */
  first?: { text: string; at: number; told?: boolean }
  /** Its last turn ended on this, not on its work. */
  trouble?: string
  /** A manager that went on three times without doing anything and rests with begun rows left. */
  unfinished?: boolean
  /** When its program last ended by itself and was opened again. */
  reopened?: number
  /** A helper's job: open until it says itself that it is finished. */
  task?: {
    state: 'open' | 'handed in'
    at: number
    result?: string
    item?: string
    /** Files it said it will change, or has changed, and since when; only reads when empty. */
    /** Its own copy of a git project: the folder, the branch, and what it was made from. */
    copy?: { folder: string; branch: string; from: string; at: number; joined?: number }
    /** A saved start request from an older version. */
    waits?: { for: 'room' | 'files'; who?: string; since: number }
    /** Its original task, including words for the agent and its sender. */
    wish?: { spec: string; text: string; from: string }
  }
  /** Measured of it and everything it started: bytes now. */
  run?: { memory: number }
  eventIds?: string[]
  history?: { session: string; path: string; end: number }
  /** The program's own transcript of this conversation, as its signals name it. */
  transcript?: { session: string; path: string }
  /** Older boards folded resting managers away. */
  idleSince?: number
  away?: number
  /** Remote Control is on in its chat, as Claude's hooks say: a reload starts the new chat with it. */
  phone?: boolean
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
  /** Its last turn ended with no word from its program: the person pressed Escape, or it broke off. */
  broken?: boolean
  /** The person pressed Escape and no new message has gone in. */
  escaped?: boolean
  /** The app closed while it was in the middle of a turn, or while it asked the person something. */
  cut?: boolean | 'question'
  checklistInbox?: ChecklistInbox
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
    /** Belongs to a message of another agent, by its id: sent, then read (inbox.ts). */
    pass?: string
    tool?: boolean
    command?: string
    partial?: boolean
    /** It grew while it was written, and its exact text has come since. Never saved. */
    grow?: { id: string; whole?: boolean; final?: boolean }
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
  health?: Health
  /** Done / next / blockers, kept from its own reports; first thing a fresh session reads. */
  progress?: import('./progress-note').Progress
  context?: number
  reloadError?: string
  reloadFailedAt?: number
  /** Reload was asked for while helpers were working: it runs once they have finished. */
  reloadWhenFree?: boolean | 'now'
  /** New work interrupted it: how often it began again since then, and when it first began. */
  reloadAgain?: { times: number; since: number }
  /** The model or level a Reload by command is to open it with, also while that Reload waits. */
  choice?: { model?: string; exact?: boolean; effort?: string }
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
  draft?: boolean
  preference?: { agent: Program; model: string; exact?: boolean; effort?: string }
  closedAt?: number
  board: Board
  selected?: string
  folder: string
  windowsLeft?: Computer['limits']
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
  /** The computers that trust this one, and why this one cannot be trusted, if so. */
  computers?: { id: string; name: string; address: string }[]
  keyGap?: string
}
export type Command = {
  /** Set by the host for a phone, never taken from it. */
  phone?: boolean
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
  add?: string
  /** Set by Director only: the program came from the person's own helper or manager setting. */
  chosen?: boolean
  effort?: string
  name?: string
  force?: boolean
  /** A device from outside may do more than look. */
  write?: boolean
  /** Share although Windows Firewall seems to block it. */
  anyway?: boolean
  roles?: Roles
}
export type Sample = Computer & { diskChange?: string; room?: number; miss: Record<string, number> }
/** A message on its way in as its program ends is kept for the person to send or drop: never lost. */
export const backInQueue = (n: Chat) => {
  const o = n.outgoing
  if (!o) {
    return n.queued
  }
  const { failed: _, in: _in, at = Date.now(), ...sent } = o
  return [{ ...sent, at, stays: 'unsure' as const }, ...(n.queued ?? [])]
}
/** What belongs to a session that runs, and never to the saved state. */
const LIVE = [
  'pending',
  'keeper',
  'startWait',
  'manualStart',
  'reloadWhenFree',
  'reloadAgain',
  'choice',
  'reloading',
  'phone',
  'workingSince',
  'queued',
  'outgoing',
  'first',
  'deferred',
  'writing',
  'coming',
  'covered',
  'screen',
  'mapUnavailable',
  'terminalIssue',
  'nativeCheck',
  'ready',
  'address',
  'step',
  'typedAt',
  'draftPending',
  'askedAt',
  'connectors'
] as const satisfies (keyof Chat)[]
/** Over and put away, and nothing in it but what is saved: it goes to disk as it is. */
const asSaved = (n: Chat) =>
  isSettled(n) &&
  !n.messages.length &&
  n.worked !== undefined &&
  LIVE.every((key) => n[key] === undefined) &&
  // Only older versions had it.
  !('reading' in n)
export function saveBoard(board: Board) {
  return job('saving', () => ({
    ...board,
    nodes: board.nodes.map((n) => {
      if (asSaved(n)) {
        return n
      }
      const deferred = unsentStart(n)
      return {
        ...n,
        deferred,
        pending: undefined,
        keeper: undefined,
        manualStart: undefined,
        reloadWhenFree: undefined,
        reloadAgain: undefined,
        choice: undefined,
        reloading: undefined,
        phone: undefined,
        // The stretch it is working on now counts as worked time when the app closes.
        worked: (n.worked ?? 0) + (n.workingSince ? Math.max(0, Date.now() - n.workingSince) : 0),
        workingSince: undefined,
        queued: (deferred ? n.queued : backInQueue(n))?.map((q) => ({ ...q, held: undefined })),
        outgoing: deferred ? n.outgoing : undefined,
        first: deferred ? n.first : undefined,
        writing: undefined,
        coming: undefined,
        unread: undefined,
        covered: undefined,
        screen: undefined,
        mapUnavailable: undefined,
        terminalIssue: undefined,
        nativeCheck: undefined,
        ready: undefined,
        address: undefined,
        step: undefined,
        startWait: undefined,
        typedAt: undefined,
        askedAt: undefined,
        reading: undefined,
        connectors: undefined,
        messages: n.messages.map(
          ({ text, from, at, tool, result, speed, files, typed, note, pass }) => ({
            text,
            typed,
            note,
            pass,
            speed,
            files,
            from,
            at,
            tool,
            result: result === 'running' ? undefined : result
          })
        )
      }
    })
  }))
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
