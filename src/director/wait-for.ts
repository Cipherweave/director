import type { Board } from './shared'
import { onlyInstall } from './ready-state'

/** Who a `--waits` text waits for. Only the install is the build's own business. */
export type WaitFor = 'person' | 'agent' | 'install' | 'time' | 'other'

/** "until 2026-12-22" or "until 2026-12-22T15:00Z": a wait for a time, over when it comes. */
const UNTIL = /\buntil\s+(\d{4}-\d{2}-\d{2}(?:[T ]\d{2}:\d{2}(?::\d{2})?(?:Z|[+-]\d{2}:?\d{2})?)?)/i
export function waitsUntil(waits?: string) {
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
  waits?: string
): WaitFor {
  if (!waits) {
    return 'other'
  }
  // The program's own words for finished work that waits for its check: not a question.
  if (/^Owner: check reported work$/.test(waits)) {
    return 'other'
  }
  if (waitsUntil(waits) !== undefined) {
    return 'time'
  }
  if (onlyInstall(waits)) {
    return 'install'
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
  return 'other'
}
