import { checkUploads, type Chat, type Command, type Upload, type View } from './shared'

/** What a computer that connects from outside may see and send. Anything not listed is refused. */
export type Rights = 'view' | 'full'
const LOOK = 'history preview sample models limits attach'.split(' ')
const CONTROL =
  'manager attachChat remove rename recall configure warm start stop retryTerminal retrySubmit send typing unqueue requeue holdQueue answer reload optimize cancel approve continue size input slash attachment'.split(
    ' '
  )
/** Read at the host without changing anything, outside the queue of changes. */
export const READS = 'history preview sample models limits'.split(' ')
export const SCREEN = 'attach size input slash attachment'.split(' ')
export function refusal(action: string, rights: Rights, phone = false) {
  // A phone reads the team, the list and the chats, and writes to a chat. Nothing else.
  if (phone && action !== 'send') {
    return 'Do this at the computer.'
  }
  if (LOOK.includes(action) || (rights === 'full' && CONTROL.includes(action))) {
    return ''
  }
  return CONTROL.includes(action) ? 'View only.' : 'Do this at the other computer.'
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
    return { action, id: text(c.id, 80), text: text(c.text, 60000) }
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
const NODE = `id parent name agent model context line state start end steps kept closing
background retired archived question helper attached stopped waitsFor worked workingSince pane
session workspace remote command output item lights folder interactive mapUnavailable terminalIssue
ready undelivered reported result event askedAt newsSince typedAt exact trouble reopened run history
idleSince away reloading conversation connectors restored held coming rest cut workingItem messages
effort heard wake health progress reloadError observed removed alerts writing completedTurn tasks depth
swapped spent pending screen`.split(/\s+/)
function cleanNode(n: Chat): Chat {
  const copy: Record<string, unknown> = {}
  for (const key of NODE) {
    if (Object.hasOwn(n, key)) {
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
    const { state, at, result, asked, item, files, reads, copy: checkout, waits } = n.task
    copy.task = { state, at, result, asked, item, files, reads, copy: checkout, waits }
  }
  if (n.history) {
    copy.history = { session: n.history.session, end: n.history.end, path: '' }
  }
  return copy as Chat
}
/**
 * What a guest gets of a Director: its board and state as the window shows them. The settings,
 * the other tabs, the recent folders and the app's own paths stay on this computer.
 */
export function cleanView(v: View): View {
  return {
    board: {
      run: v.board.run,
      areas: v.board.areas,
      nodes: v.board.nodes.map(cleanNode),
      finished: v.board.finished?.map((n) => cleanNode(n as Chat))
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
