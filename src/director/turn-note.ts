// Told to an agent as its turn starts: the facts of its own list. No order stands in it, and it
// has nothing to mark: the app reads what it answers (keep-list.ts).
import { keepsList } from './checklist'
import { checker, itemMark, itemOwner, openItems, sections, todo, toCheck } from './item-state'
import { quoted } from './quoted'
import type { MapCheck } from '../shared/agent-map/types'
import type { Board, Chat } from './shared'

const CLI = 'director orchestration checklist'
const SHOWN = 8
const LATE = 120000
const KEPT =
  'Director keeps this list from your answers: say plainly what is finished, how it was checked and where the person has it.'
const BY_HAND = `Mark what you work on: ${CLI} --doing "words of the item". Finished: --done "words" --proof "how you checked". Built and tested, waiting only for install: --ready "words" --in BUILD --proof "test passed".`

const ago = (t: number, now: number) => {
  const m = Math.round((now - t) / 60000)
  return m < 120 ? `${m} min ago` : `${Math.round(m / 60)} hours ago`
}
/** When somebody last did something for it. */
function worked(board: Board, c: MapCheck, now: number) {
  const on = board.nodes.filter(
    (n) => c.given?.includes(n.id) || (c.state === 'doing' && c.assignee === n.id)
  )
  return Math.max(0, ...on.map((n) => (n.workingSince ? now : (n.result?.at ?? 0))))
}
const newsOf = (c: MapCheck) => c.updated ?? c.created ?? 0
/** Work went on after its last news. */
const late = (board: Board, c: MapCheck, now: number) =>
  newsOf(c) > 0 && worked(board, c, now) - newsOf(c) > LATE
function stands(board: Board, c: MapCheck, now: number) {
  const said = c.progress ? quoted(c.progress, 100) : ''
  const news = newsOf(c)
  if (late(board, c, now)) {
    return ` (worked on since its last news, ${ago(news, now)}${said && `: ${said}`})`
  }
  return c.state === 'doing' ? ` (in work${said && `: ${said}`})` : said && ` (${said})`
}
function list(items: MapCheck[], row: (c: MapCheck) => string) {
  const more = items.length - SHOWN
  return [
    ...items.slice(0, SHOWN).map((c) => `- ${quoted(c.text, 110).slice(1, -1)}${row(c)}`),
    ...(more > 0 ? [`- and ${more} more: ${CLI} --json`] : [])
  ]
}

/** `kept`: the app reads the answers; else the agent is told how to mark its items itself. */
export function turnNote(board: Board, n: Chat, kept = false, now = Date.now()) {
  if (!keepsList(n)) {
    return
  }
  const mine = sections(board, n)
  const own = new Set(openItems(board, n))
  // Its own, and what a helper of it is on when the last news of that is old.
  const items = mine.flatMap((a) =>
    a.checks.filter((c) => {
      const helper = itemMark(board, a, c) === 'doing' && itemOwner(board, a, c) !== n
      return !todo(c) && (helper ? late(board, c, now) : own.has(c))
    })
  )
  const asked = mine.flatMap((a) => a.checks.filter((c) => itemMark(board, a, c) === 'asks'))
  const check = toCheck(board, n)
  const later = board.areas.flatMap((a) =>
    a.checks.filter(
      (c) => itemMark(board, a, c) === 'update' && (!n.parent || checker(board, c) === n)
    )
  )
  const names = [...new Set(later.map((c) => (c.release === 'next' ? '' : c.release)))]
  const open = [
    ...list(
      asked,
      (c) => ` (waits for the person${c.question ? `: ${quoted(c.question, 160)}` : ''})`
    ),
    ...list(items, (c) => stands(board, c, now))
  ]
  if (!open.length && !check.length) {
    return
  }
  return [
    ...(open.length ? ['Your open checklist items in Director:', ...open] : []),
    ...(check.length
      ? [
          'Finished, waits for your check:',
          ...list(check, (c) => {
            const by = board.nodes.find((x) => x.id === c.maker)
            const who = by && by !== n ? `, by ${quoted(by.name, 60).slice(1, -1)}` : ''
            return c.installedIn
              ? `${who}: installed, confirm with --done and --proof`
              : `${who}${c.progress ? `: ${quoted(c.progress, 100)}` : ''}`
          })
        ]
      : []),
    ...(later.length
      ? [
          `In the next update: ${later.length} item${later.length === 1 ? '' : 's'}${names.some(Boolean) ? ` (${names.map((x) => x || 'no name').join(', ')})` : ''}.`
        ]
      : []),
    kept ? KEPT : BY_HAND
  ].join('\n')
}
