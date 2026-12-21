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
export function refusal(action: string, rights: Rights) {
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
export function cleanCommand(raw: unknown): Command {
  const c = raw as Record<string, unknown> | null
  const action = text(c?.action, 32)
  if (!c || typeof c !== 'object' || !action) {
    throw new Error('Invalid message.')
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
const NODE =
  'computer nativeCheck eventIds transcript transcriptCursor notes cutOff news reminder'.split(' ')
function cleanNode(n: Chat): Chat {
  const copy: Record<string, unknown> = { ...n }
  for (const key of NODE) {
    delete copy[key]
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
    board: { ...v.board, nodes: v.board.nodes.map(cleanNode) },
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
