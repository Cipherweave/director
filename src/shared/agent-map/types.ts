export type AgentNode = {
  id: string
  parent: string | null
  name: string
  /** What the person calls it on the map. Agents never see it: they use `name`. */
  label?: string
  agent: string
  model: string
  context?: number
  line: string
  state:
    | 'Working'
    | 'Done'
    | 'Stopped'
    | 'Failed'
    | 'Connection lost'
    | 'Waiting for you'
    | 'Waiting'
    | 'Starting'
    | 'Paused'
    | 'Idle'
  since?: number
  start: number
  end?: number
  steps?: string[]
  kept?: boolean
  closing?: boolean
  background?: number
  retired?: boolean
  archived?: boolean
  question?: boolean
  helper?: string
  /** An existing chat the person attached as a manager; it can become a tab again. */
  attached?: boolean
  /** Why it ended before its work was finished, in words. */
  stopped?: string
  /** Its own heavy step (a build, a test) that goes on, or waits for memory, without it, and since when it waits. */
  step?: { name: string; waiting: boolean; since?: number; wait?: string }
  startWait?: string
  /** Queued, or resting by the app: what it waits for, in words. */
  waitsFor?: string
  /** The same in two or three words, for the row. With it the row's dot is empty: it does not work. */
  waits?: string
  /** A Reload of it was interrupted by new work and waits: the row says so while it works. */
  reloadAgain?: { times: number; since: number }
  /** Time spent working so far, and since when it has been working now: the row's timer. */
  worked?: number
  workingSince?: number
  /** How much of `worked` belongs to the chats before this one: a new chat starts at zero. */
  workedBefore?: number
  pane?: string
  session?: string
  workspace?: string
  remote?: string
  /** A background task: what it runs, and the last readable line it wrote. */
  command?: string
  output?: string
  /** The checklist item it works on now. */
  item?: string
  linkedItems?: Pick<MapCheck, 'id' | 'text' | 'state'>[]
  /** Ids of the items worked on now by this agent, or by a helper under it: they light with it. */
  lights?: string[]
}
export type MapCheck = {
  id: string
  text: string
  state: 'open' | 'doing' | 'done'
  assignee?: string
  /** The helpers started for it. It is worked on exactly while one of them works. */
  given?: string[]
  why?: string
  doneWhen?: string
  requests?: { from: string; at: number }[]
  /** Explicit failure and its reason, kept until work begins again or finishes. */
  failed?: string
  progress?: string
  files?: string
  proof?: string
  /** Its agent did its part: someone else installs or checks it. Still an open item. */
  ready?: boolean
  /** Tested build waiting for install; then waiting for its owner to confirm. */
  builtIn?: string
  /** When work on it began. Never cleared: a begun row does not look untouched again. */
  started?: number
  installedIn?: string
  /** Who did it, and what it said word for word: how it was checked, where the person has it. */
  maker?: string
  checked?: string
  reached?: string
  /** It goes out later with this update; "next" while that one has no name. */
  release?: string
  /** The question only the person can answer, and who asked it. */
  question?: string
  asker?: string
  /** When an agent or the person marked it by a command: the app does not overrule that. */
  marked?: number
  /** Nobody can go on with it now: a person is needed ("Sam: the price"). */
  waits?: string
  /** Who set the wait and when. It stands until an agent clears it or marks the row anew. */
  waitsBy?: string
  waitsAt?: number
  /** The words of the item that comes first. */
  after?: string
  /** From an older version: taken once, then left for another item. Reads as open. */
  paused?: boolean
  /** When its progress line was written: a line older than the work says so. */
  said?: number
  /** The agent or person who wrote the progress line. */
  saidBy?: string
  /** Its helpers as last seen, at work or not, and the last change among them (row-facts.ts). */
  people?: Record<string, { on: boolean; name: string }>
  last?: {
    who: string
    what: 'started' | 'stopped working' | 'was interrupted' | 'came back'
    at: number
  }
  created?: number
  updated?: number
  completed?: number
  revision: number
}
/**
 * What the list shows for an item. asks = waits for an answer of the person; ready = finished,
 * the agent above checks it; update = finished and checked, goes out later; done needs proof.
 */
export type ItemMark =
  | 'open'
  | 'failed'
  | 'started'
  | 'doing'
  | 'asks'
  | 'ready'
  | 'update'
  | 'confirm'
  | 'done'
export type MapArea = { id: string; name: string; manager?: string; checks: MapCheck[] }
export type AgentBoard = {
  run: string
  nodes: AgentNode[]
  areas: MapArea[]
  /** Completed helpers, grouped under their manager on the map. */
  finished?: AgentNode[]
}
