import { checkUploads, type Chat, type Command, type Upload, type View } from './shared'

/** What a computer that connects from outside may see and send. Anything not listed is refused. */
export type Rights = 'view' | 'full'
const LOOK = 'history preview sample breakdown models limits attach'.split(' ')
const CONTROL =
  'manager attachChat remove rename recall configure warm start stop retryTerminal retrySubmit send typing unqueue requeue holdQueue answer reload optimize cancel approve continue size input slash attachment'.split(
    ' '
  )
/** Goes to the shared Director itself, outside the queue of changes: it changes nothing there. */
export const READS = 'history preview sample breakdown models limits typing'.split(' ')
export const SCREEN = 'attach size input slash attachment'.split(' ')
export function refusal(action: string, rights: Rights, phone = false) {
  // A phone reads the team, the list and the chats, and writes to a chat. Nothing else.
  if (phone && action !== 'send') {
    return 'Do this at the computer.'
  }
  if (LOOK.includes(action) || (rights === 'full' && CONTROL.includes(action))) {
    return ''
  }
  return CONTROL.includes(action)
    ? 'View only: you can look here, not write.'
    : 'Do this at the other computer.'
}
const text = (v: unknown, most: number) =>
  typeof v === 'string' && v.length <= most ? v : undefined
const whole = (v: unknown) => (Number.isSafeInteger(v) ? (v as number) : undefined)
function files(v: unknown) {
  if (!Array.isArray(v)) {
    return
  }
  const list = v.map((f): Upload => {
    const name = text(f?.name, 255)
    const type = text(f?.type, 255)
    if (name === undefined || type === undefined || !(f.bytes instanceof Uint8Array)) {
      throw new Error('Invalid message.')
    }
    return { name, type, bytes: f.bytes }
  })
  checkUploads(list)
  return list
}
/** A command of a guest, rebuilt from the fields the window itself sends; the tab is never taken from it. */
export function cleanCommand(raw: unknown, phone = false): Command {
  const c = raw as Record<string, unknown> | null
  const action = text(c?.action, 32)
  if (!c || typeof c !== 'object' || !action) {
    throw new Error('Invalid message.')
  }
  if (phone) {
    if (c.files !== undefined || c.bytes !== undefined) {
      throw new Error('Send text only from a phone.')
    }
    return { action, id: text(c.id, 80), text: text(c.text, 60000), phone: true }
  }
  const agent = c.agent === 'claude' || c.agent === 'codex' ? c.agent : undefined
  const clean: Command = {
    action,
    id: text(c.id, 80),
    text: text(c.text, 1048576),
    before: whole(c.before),
    after: whole(c.after),
    agent,
    model: text(c.model, 96),
    effort: text(c.effort, 16),
    name: text(c.name, 255),
    force: c.force === true ? true : undefined,
    x: whole(c.x),
    y: whole(c.y),
    files: files(c.files),
    bytes: c.bytes instanceof Uint8Array ? c.bytes : undefined
  }
  if (action === 'attachment') {
    // A path of the guest means nothing here: only the bytes it sent are placed.
    clean.text = ''
    if (!clean.bytes?.length) {
      throw new Error('Could not read that file.')
    }
  }
  return clean
}
const NODE = new Set(
  `id parent name label agent model context line state start end steps kept closing
background retired archived question helper attached stopped waitsFor worked workedBefore workingSince pane
session workspace remote command output item linkedItems lights folder interactive mapUnavailable terminalIssue
ready reported result askedAt typedAt exact trouble reopened run history
idleSince away reloading conversation connectors restored held coming rest cut workingItem messages
effort heard health progress reloadError reloadFailedAt observed removed alerts writing completedTurn tasks depth
swapped spent pending screen step reloadWhenFree reloadAgain`.split(/\s+/)
)
function cleanNode(n: Chat): Chat {
  const copy: Record<string, unknown> = {}
  // What it has is far less than what it may have, and a board can hold tens of thousands.
  for (const key of Object.keys(n)) {
    if (NODE.has(key)) {
      copy[key] = n[key as keyof Chat]
    }
  }
  // Only the person's queued words belong in the guest's chat, as on the phone.
  copy.queued = n.queued?.filter((m) => m.from === 'You')
  copy.outgoing = n.outgoing?.from === 'You' ? n.outgoing : undefined
  if (n.deferred) {
    copy.deferred = { text: '', files: [], returning: n.deferred.returning }
  }
  if (n.task) {
    const { state, at, result, item, copy: checkout, waits } = n.task
    copy.task = { state, at, result, item, copy: checkout, waits }
  }
  if (n.history) {
    copy.history = { session: n.history.session, end: n.history.end, path: '' }
  }
  return copy as Chat
}
/** An agent that did not change stays the same object, so the window need not draw it again. */
const theirs = new WeakMap<object, Chat>()
function theirNode(n: Chat): Chat {
  const known = theirs.get(n)
  if (known) {
    return known
  }
  if (![n.id, n.name, n.agent, n.state, n.label ?? ''].every(isText)) {
    throw new Error('Not a view.')
  }
  const clean = cleanNode(n)
  theirs.set(n, clean)
  return clean
}
const isArea = (a: View['board']['areas'][number]) =>
  typeof a?.id === 'string' &&
  typeof a.name === 'string' &&
  Array.isArray(a.checks) &&
  a.checks.every((c) => [c?.id, c?.text, c?.state, c?.waits ?? ''].every(isText))
const isText = (v: unknown) => typeof v === 'string'
/** At the guest: of what the other computer sent only what a view may have, whoever sent it. */
const AGENTS = 20000
export function theirView(v: View): View {
  const { areas, finished = [] } = v.board
  const lists = [v.board.nodes, areas, finished, v.screens ?? [], v.available ?? []]
  if (!lists.every(Array.isArray) || !areas.every(isArea) || !(v.screens ?? []).every(isText)) {
    throw new Error('Not a view.')
  }
  // A home computer of 1.3.0 or older sends every agent there ever was: here too the newest do.
  const large = v.board.nodes.length + finished.length > AGENTS
  if (large && !v.board.nodes.every((n) => isText(n?.id) && isText(n.name))) {
    throw new Error('Not a view.')
  }
  const board = large ? newestOf(v.board) : v.board
  const { nodes } = board
  // The map follows each agent by its id, and a board of ours names nobody twice.
  const twice = (list: { id: string }[]) => new Set(list.map((n) => n?.id)).size < list.length
  if (nodes.length + finished.length > AGENTS || twice(nodes) || twice(finished)) {
    throw new Error('Not a board.')
  }
  return cleanView({ ...v, board }, theirNode)
}
/** So many agents another computer gets: it takes at most AGENTS, and each one costs its line time. */
const SENT = 5000
/** Of the archived ones so many leave at once, or each new one would move the whole list. */
const STEP = 1000
/**
 * At the home computer: a board for another one. All that are not archived go, and the newest of the
 * archived; with each go those it hangs under. So do the few old ones the checklist speaks of. Nothing is taken off the board itself.
 */
export function newestOf(board: View['board']): View['board'] {
  const { nodes } = board
  if (nodes.length <= SENT) {
    return board
  }
  const from = Math.ceil((nodes.length - SENT) / STEP) * STEP
  const byId = new Map(nodes.map((n) => [n.id, n]))
  const kept = new Set<Chat>()
  // Whom a section belongs to, and whom an open row waits for by name (wait-for.ts): else the other
  // computer takes that name for a person who is asked.
  const waited = new Set<string>()
  const named = new Set<Chat | undefined>()
  for (const area of board.areas) {
    named.add(byId.get(area.manager ?? ''))
    for (const c of area.checks) {
      if (c.state !== 'done' && c.waits?.includes(':')) {
        waited.add(c.waits.split(':', 1)[0].trim().toLowerCase())
      }
    }
  }
  if (waited.size) {
    // Of several with one name the last one.
    const byName = new Map<string, Chat>()
    for (const n of nodes) {
      const name = n.name.trim().toLowerCase()
      if (waited.has(name)) {
        byName.set(name, n)
      }
    }
    byName.forEach((n) => named.add(n))
  }
  nodes.forEach((n, i) => {
    let next: Chat | undefined = i >= from || !n.archived || named.has(n) ? n : undefined
    while (next && !kept.has(next)) {
      kept.add(next)
      next = next.parent ? byId.get(next.parent) : undefined
    }
  })
  return { ...board, nodes: nodes.filter((n) => kept.has(n)) }
}
/**
 * What a guest gets of a Director: its board and state as the window shows them. The settings,
 * the other tabs, the recent folders and the app's own paths stay on this computer.
 */
export function cleanView(v: View, node = cleanNode): View {
  return {
    board: {
      run: v.board.run,
      areas: v.board.areas,
      nodes: v.board.nodes.map((n) => node(n)),
      finished: v.board.finished?.map((n) => node(n as Chat))
    },
    selected: v.selected,
    folder: v.folder,
    available: v.available,
    windows: v.windows,
    wsl: v.wsl,
    version: v.version,
    screens: v.screens,
    terminal: v.terminal,
    draft: v.draft,
    blocked: v.blocked,
    launchError: v.launchError,
    setupNotice: v.setupNotice,
    error: v.error,
    plan: v.plan,
    quotas: v.quotas,
    windowsLeft: v.windowsLeft,
    closedAt: v.closedAt,
    roles: { director: '', manager: '' },
    theme: 'system'
  }
}
