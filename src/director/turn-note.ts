import { readBoardFacts, boardIndex } from './board-index'
// Told to an agent as its turn starts: the facts of its own list, and where it is not true.
import { keepsList } from './checklist'
import {
  atWork,
  checker,
  itemMark,
  itemOwner,
  openItems,
  sections,
  todo,
  toCheck,
  under,
  givenTo
} from './item-state'
import { isHelper } from './task'
import { quoted } from './quoted'
import { nobodyOn, noRow, setARow } from '../shared/agent-map/checklist-words'
import type { MapCheck } from '../shared/agent-map/types'
import type { Board, Chat } from './shared'

const CLI = 'director orchestration checklist'
const SHOWN = 8
const LATE = 120000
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

/** Facts that show the list is not true: nobody's opinion, only who runs and what the rows say. */
function untrue(board: Board, n: Chat) {
  const mine = sections(board, n)
  const going = mine.flatMap((a) => a.checks).filter((c) => c.state === 'doing' && !todo(c))
  const loose = board.nodes.filter(
    (h) =>
      isHelper(h) &&
      !h.archived &&
      !h.removed &&
      under(board, h, n.id) &&
      h.id !== n.id &&
      atWork(board, h.id) &&
      !going.some((c) => c.given?.includes(h.id) || c.assignee === h.id)
  )
  const idle = mine.flatMap((a) =>
    a.checks.filter(
      (c) =>
        c.state === 'doing' &&
        !todo(c) &&
        !c.waits &&
        itemMark(board, a, c) === 'started' &&
        // A row a working helper will come to is that helper’s, not nobody’s.
        !givenTo(board, c).some((h) => atWork(board, h.id))
    )
  )
  return [
    ...(loose.length ? [noRow(loose.map((h) => quoted(h.name, 60)).join(', '))] : []),
    ...(idle.length ? [nobodyOn(idle.map((c) => quoted(c.text, 80)).join(', '))] : [])
  ]
}

export function turnNote(board: Board, n: Chat, now = Date.now()) {
  return readBoardFacts(board, () => {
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
        (c) =>
          ` (waits for the person${c.question ? `: ${quoted(c.question, 160)}` : c.waits ? `: ${quoted(c.waits, 160)}` : ''})`
      ),
      ...list(items, (c) => stands(board, c, now))
    ]
    const facts = n.parent ? untrue(board, n) : []
    if (!open.length && !check.length && !facts.length) {
      return
    }
    return [
      ...(open.length ? ['Your open checklist items in Director:', ...open] : []),
      ...(check.length
        ? [
            'Finished, waits for your check:',
            ...list(check, (c) => {
              const by = boardIndex(board).byId.get(c.maker ?? '')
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
      ...facts,
      setARow
    ].join('\n')
  })
}
