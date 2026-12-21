// The push: "Room for 4 more. 7 items have no agent: ...", said to whoever answers for those items.
// It is the only voice about free items while there is room; open-work.ts speaks when there is
// none. `spoke` below makes the two share one key: a list said with room is never said again, one
// said without room is said once more when there is some.
import { freeBy, workKey } from './free-work'
import { ONLY_NAMES, quoted } from './quoted'
import type { Board, Chat } from './shared'

export const EVERY = 10 * 60000
const SHOWN = 5

/** What was last said to each agent: the list (as a key) and when. Kept by the caller. */
export type Memory = Map<string, { key: string; at: number }>
export type Push = { to: Chat; key: string; text: string }
export type Settings = {
  board: Board
  now: number
  /** How many more agents fit, counted by the app. */
  room: number
  /** `Only tell me` and `Off` never push. */
  mode?: 'automatic' | 'tell' | 'off'
  /** Another project was told of this room just now: this one hears at the next look. */
  later?: boolean
  /** The plan this agent would use is at its reserve: nothing can start, so nothing is said. */
  atReserve?: (n: Chat) => boolean
  memory: Memory
}

const live = (n: Chat) => !n.archived && !n.removed && !n.retired && !n.closing && !n.away
/** Never to one the person paused, nor one that waits for their answer. */
const quiet = (n: Chat) => !!n.held || !!n.question

/** Those for whom there is room now: about free items only the push speaks to them. */
const roomy = new WeakSet<Chat>()
export const pushSpeaks = (n: Chat) => roomy.has(n)

export function text(room: number, items: { text: string }[]) {
  const shown = items
    .slice(0, SHOWN)
    .map((c) => quoted(c.text, 60))
    .join(', ')
  const more = items.length > SHOWN ? ` and ${items.length - SHOWN} more` : ''
  const no = items.length === 1 ? '1 item has' : `${items.length} items have`
  return `Room for ${room} more. ${no} no agent: ${shown}${more}. Start helpers for what fits; for the rest mark why: --waits "who: what" or --after "item". ${ONLY_NAMES}`
}

/**
 * Who is to hear what now. Said once per list: the same free items are never said again, even
 * with more room, because a manager that started nothing will not start something now. A change
 * of the list may speak again after 10 minutes. Remembers what it returns.
 */
export function pushDue(given: Settings) {
  const { board, now, room, mode = 'automatic', later, atReserve, memory } = given
  const out: Push[] = []
  const agents = board.nodes.filter((n) => (!n.parent || n.kept) && live(n))
  const by = freeBy(board, agents)
  for (const n of agents) {
    const open = mode === 'automatic' && room >= 1 && !atReserve?.(n)
    void (open ? roomy.add(n) : roomy.delete(n))
    if (!by.some((g) => g.to === n)) {
      const last = memory.get(n.id)
      if (last?.key) {
        memory.set(n.id, { key: '', at: last.at })
      }
    }
  }
  if (mode !== 'automatic' || room < 1 || later) {
    return out
  }
  for (const { to, items } of by) {
    const key = workKey(items)
    const last = memory.get(to.id)
    if (
      quiet(to) ||
      atReserve?.(to) ||
      last?.key === key ||
      (to.openAsked?.key === key && to.openAsked.room) ||
      (last && now - last.at < EVERY)
    ) {
      continue
    }
    memory.set(to.id, { key, at: now })
    spoke(to, key)
    out.push({ to, key, text: text(room, items) })
  }
  return out
}

/** Said, so open-work.ts will not ask the same agent again; it still tells its parent once. */
export function spoke(n: Chat, key: string) {
  n.openAsked = { ...(n.openAsked?.key === key ? n.openAsked : { key }), room: true }
}
