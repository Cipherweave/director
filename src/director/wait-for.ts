import { sameName } from '../shared/agent-map/layers'
import type { MapCheck } from '../shared/agent-map/types'
import type { Board, Chat } from './shared'
import { onlyInstall } from './ready-state'

/** Who a `--waits` text waits for. Only the install is the build's own business. */
export type WaitFor = 'person' | 'agent' | 'install' | 'time' | 'program' | 'other'

/** "until 2026-12-22" or "until 2026-12-22T15:00Z": a wait for a time, over when it comes. */
const UNTIL = /\buntil\s+(\d{4}-\d{2}-\d{2}(?:[T ]\d{2}:\d{2}(?::\d{2})?(?:Z|[+-]\d{2}:?\d{2})?)?)/i
export function waitsUntil(waits?: string, now = Date.now()) {
  const clock = /^until\s+([01]\d|2[0-3]):([0-5]\d)$/i.exec(waits?.trim() ?? '')
  if (clock) {
    const date = new Date(now)
    const today = date.setHours(Number(clock[1]), Number(clock[2]), 0, 0)
    // "until 00:12", said at 23:43, is tomorrow. A time just missed stays missed.
    return now - today > 12 * 3600000 ? date.setDate(date.getDate() + 1) : today
  }
  const at = waits && UNTIL.exec(waits)?.[1]
  const t = at ? Date.parse(at.replace(' ', 'T')) : NaN
  return Number.isFinite(t) ? t : undefined
}
const AGENT_WORDS = /\b(?:manager|helper|worker|agent|parent|child|director's team)\b/i
const PERSON_WORDS =
  /\b(?:the person|the owner|owner|user|you|your|yours)\b|\b[A-Z][\p{L}]+['’]s (?:OK|ok|okay|yes|go|approval|decision|answer|click|password|permission)\b|\b(?:ok|okay|approval|approve|decision|decide|click|answer|password|permission|sign in|pay)\b/iu

/**
 * The person's name comes from the board when it knows one (`board.person`), else the words
 * decide: nobody is hard-coded.
 */
export function waitFor(
  board: Pick<Board, 'nodes'> & { person?: string },
  waits?: string,
  now = Date.now()
): WaitFor {
  if (!waits) {
    return 'other'
  }
  // The program's own words for finished work that waits for its check: not a question.
  if (/^Owner: check reported work$/.test(waits)) {
    return 'other'
  }
  if (/^program:\s*\S/i.test(waits)) return 'program'
  if (waitsUntil(waits, now) !== undefined) {
    return 'time'
  }
  const [, head = '', body = waits] = /^([^:]{1,48}):\s*(.*)$/s.exec(waits) ?? []
  const name = board.person?.trim().toLowerCase()
  if (
    name &&
    (head.toLowerCase() === name ||
      waits.toLowerCase().includes(`${name}’s`) ||
      waits.toLowerCase().includes(`${name}'s`))
  ) {
    return 'person'
  }
  const isNode = (h: string) =>
    !!h && board.nodes.some((n) => n.name.toLowerCase() === h.toLowerCase().trim())
  const agentHead = AGENT_WORDS.test(head) || (isNode(head) && head.toLowerCase() !== 'director')
  if (PERSON_WORDS.test(body) && !(agentHead && !/\b(?:the person|owner|your|you)\b/i.test(body))) {
    return 'person'
  }
  if (agentHead || head.trim().toLowerCase() === 'director') {
    return 'agent'
  }
  // "Sam: clean computer": a name that is no agent of the board is a person.
  // ...when it tells that someone what to do ("Sam: turn on remote control"). "Mac: Director has
  // no Mac package" names a thing and states a fact: nobody is asked, it is no question.
  if (
    /^\s*\p{Lu}[\p{L}'’.-]*(?:\s+\p{Lu}[\p{L}'’.-]*)?\s*$/u.test(head) &&
    /^\s*\p{Ll}/u.test(body)
  ) {
    return 'person'
  }
  return onlyInstall(waits) ? 'install' : 'other'
}

/** An explicit wait for the agent above needs its reply, even while that agent rests. */
export function waitAgent(board: Board, actor: Chat, waits?: string, kind = waitFor(board, waits)) {
  const head = /^([^:]{1,48}):/.exec(waits ?? '')?.[1].trim()
  if (!head) return
  const parent = board.nodes.find((n) => n.id === actor.parent && sameName(n.name, head))
  if (parent) return parent
  if (kind !== 'agent') return
  return board.nodes.find(
    (n) => n !== actor && !n.archived && !n.retired && !n.removed && sameName(n.name, head)
  )
}

/**
 * Put on hold by the Director, in whatever words: it stays until the Director or the person lifts
 * it. A time, a program or another agent it named ends as each of those does.
 */
export function onHold(board: Board, item: MapCheck, now = Date.now()) {
  if (!item.waits || !item.waitsBy || item.state === 'done') return false
  const by = board.nodes.find((n) => n.id === item.waitsBy)
  if (!by || by.parent) return false
  const kind = waitFor(board, item.waits, now)
  if (kind === 'time' || kind === 'program') return false
  return kind !== 'agent' || !waitAgent(board, by, item.waits, kind)
}

/**
 * A wait for the one above or the person that an agent gave itself. Nobody said that work may stop
 * there: it counts as a question. Finished work that waits for a look is no question.
 */
export function asksOnly(board: Board, item: MapCheck) {
  if (!item.waits || item.ready || item.state === 'done') return false
  const by = board.nodes.find((n) => n.id === item.waitsBy)
  if (!by?.parent) return false
  const kind = waitFor(board, item.waits)
  return kind === 'person' || waitAgent(board, by, item.waits, kind)?.id === by.parent
}
