import { readBoardFacts, boardIndex, boardNow } from './board-index'
// The checklist keeps itself true. A status that is a fact (who works now, which build is
// installed) is computed in item-state.ts. A status that is a claim (a wait, a question, finished
// work that waits for a check) is stored, and every claim here has an end that comes by itself:
// - the person: they write to whoever waits (or about it to anyone above), or its setter reports
//   again without saying it again;
// - an agent: it hands in, finishes or is gone;
// - a time: it comes;
// - the install: that is finished work, never a wait;
// - and none outlives the agent that set it.
import type { MapArea, MapCheck } from '../shared/agent-map/types'
import { itemOwner } from './item-state'
import { waitFor, waitsUntil } from './wait-for'
import type { Board, Chat } from './shared'

/** The program's own words for a hand-in, from before items were handed to the manager to check. */
const OLD_CHECK = /^Owner: check reported work$/
/** Words of the app are no answer. */
const APP = ['Team', 'Timer', 'Director app']
const COMMON = new Set(
  'about again after before check first other please really should still their there thing which would could being doing'.split(
    ' '
  )
)

const gone = (n?: Chat) => !n || n.archived || n.removed || n.retired
const node = (board: Board, id?: string) => boardIndex(board).byId.get(id ?? '')

/** Who set a wait: recorded since waits carry it; for an older one, whoever the item is with. */
function setter(board: Board, area: MapArea, item: MapCheck) {
  return item.waitsBy ? node(board, item.waitsBy) : itemOwner(board, area, item)
}
const since = (item: MapCheck) => item.waitsAt ?? item.marked ?? item.updated ?? item.created ?? 0

/** The first message from somebody else after `t`. */
const heard = (n: Chat, t: number, from?: (f: string) => boolean) =>
  n.messages.find(
    (m) =>
      !m.tool &&
      !m.note &&
      (m.at ?? 0) > t &&
      m.from !== n.name &&
      !APP.includes(m.from) &&
      (!from || from(m.from))
  )

const keyWords = (text: string) =>
  new Set(
    text
      .toLowerCase()
      .replace(/[^\p{L}\p{N}]+/gu, ' ')
      .split(' ')
      .filter((w) => w.length >= 5 && !COMMON.has(w))
  )
/** A message of the person that speaks of what the wait is for. */
function about(text: string, item: MapCheck) {
  const body = (/^[^:]{1,48}:\s*(.*)$/s.exec(item.waits!)?.[1] ?? item.waits!) + ' ' + item.text
  const have = keyWords(text)
  return [...keyWords(body)].some((w) => have.has(w))
}

/** The setter took up its work again and reported: a wait it did not say again is over. */
function reportedAgain(n: Chat, t: number) {
  const m = heard(n, t)
  return !!m && (n.result?.at ?? 0) > (m.at ?? 0)
}

function personAnswered(board: Board, n: Chat | undefined, item: MapCheck, t: number) {
  for (let c = n, i = 0; c && i < 16; i++, c = c.parent ? node(board, c.parent) : undefined) {
    const m = c.messages.find(
      (x) => x.from === 'You' && !x.tool && (x.at ?? 0) > t && about(x.text, item)
    )
    if (m) {
      return true
    }
  }
  return false
}

/** The agents an agent-wait names: by name, else the manager or the helpers it speaks of. */
function waitedOn(board: Board, area: MapArea, item: MapCheck, by?: Chat) {
  const head = (/^([^:]{1,48}):/.exec(item.waits!)?.[1] ?? '').trim().toLowerCase()
  const named = boardIndex(board).names.get(head) ?? []
  if (named.length) {
    return named
  }
  if (/\bmanager\b/i.test(item.waits!)) {
    return [node(board, area.manager)].filter((n): n is Chat => !!n)
  }
  if (/\b(?:helper|worker|child)\b/i.test(item.waits!)) {
    return (item.given ?? []).flatMap((id) => node(board, id) ?? [])
  }
  if (/\bparent\b/i.test(item.waits!) && by?.parent) {
    return [node(board, by.parent)].filter((n): n is Chat => !!n)
  }
  return []
}
/** It did what was waited for: handed in, finished, or is gone. */
const agentDone = (n: Chat, t: number) =>
  gone(n) ||
  n.state === 'Done' ||
  (n.task?.state === 'handed in' && (n.task.at ?? 0) > t) ||
  (!!n.result?.handed && (n.result.at ?? 0) > t)

/** Why the wait is over, or undefined while it holds. */
export function waitOver(board: Board, area: MapArea, item: MapCheck, now = boardNow(board)) {
  return readBoardFacts(board, () => {
    if (!item.waits || item.state === 'done') {
      return item.waits ? 'done' : undefined
    }
    const by = setter(board, area, item)
    if (gone(by)) {
      return 'its setter is gone'
    }
    const t = since(item)
    if (OLD_CHECK.test(item.waits)) {
      return 'finished work goes to its manager to check'
    }
    const who = waitFor(board, item.waits)
    if (who === 'install') {
      return 'the install is ready, not a wait'
    }
    if (who === 'time') {
      return now >= waitsUntil(item.waits)! ? 'its time came' : undefined
    }
    if (who === 'agent') {
      const on = waitedOn(board, area, item, by)
      if (!on.length || on.every((n) => agentDone(n, t))) {
        return on.length ? 'the agent it waited for handed in' : 'no such agent'
      }
    }
    if (who === 'person' && personAnswered(board, by, item, t)) {
      return 'the person answered'
    }
    if (by && reportedAgain(by, t)) {
      return 'its setter reported again without it'
    }
    return undefined
  })
}

/**
 * Brings every stored claim of the board up to date. Run on every tick and after every command:
 * it costs a pass over the items and touches only what changed. Returns how many it changed.
 */
export function syncPlan(board: Board, now = boardNow(board)) {
  return readBoardFacts(board, () => {
    let changed = 0
    const edits: { original: MapCheck; value: MapCheck }[] = []
    for (const area of board.areas) {
      for (const original of area.checks) {
        const c = { ...original }
        edits.push({ original, value: c })
        // Also the one-time step for rows saved before: an agent or committed work means begun.
        if (
          !c.started &&
          c.state !== 'done' &&
          (c.state === 'doing' || c.given?.length || c.maker || c.builtIn || c.paused)
        ) {
          c.started = c.marked ?? c.updated ?? now
          c.revision++
          changed++
        }
        if (c.state === 'done') {
          if (c.waits || c.question || c.waitsBy) {
            Object.assign(c, { waits: undefined, waitsBy: undefined, waitsAt: undefined })
            Object.assign(c, { question: undefined, asker: undefined })
            c.revision++
            changed++
          }
          continue
        }
        const over = c.waits && waitOver(board, area, c, now)
        if (over) {
          const old = OLD_CHECK.test(c.waits!) || waitFor(board, c.waits) === 'install'
          Object.assign(c, { waits: undefined, waitsBy: undefined, waitsAt: undefined })
          // The wait ends; whether the row is finished is its manager's to say, never the app's.
          if (old && !c.maker) {
            c.maker = c.assignee
          }
          Object.assign(c, { updated: now, revision: c.revision + 1 })
          changed++
        }
        if (c.after) {
          const first = board.areas
            .flatMap((a) => a.checks)
            .find((x) => x !== original && x.text.toLowerCase().includes(c.after!.toLowerCase()))
          if (!first || first.state === 'done' || first.ready) {
            Object.assign(c, { after: undefined, updated: now, revision: c.revision + 1 })
            changed++
          }
        }
        // Questions were found by reading chats, which the app no longer does.
        if (c.question) {
          Object.assign(c, { question: undefined, asker: undefined, revision: c.revision + 1 })
          changed++
        }
      }
    }
    return {
      changed,
      edits: edits.filter(({ original, value }) => original.revision !== value.revision)
    }
  })
}

export function selfSync(board: Board, now = boardNow(board)) {
  const plan = syncPlan(board, now)
  for (const { original, value } of plan.edits) {
    Object.assign(original, value)
  }
  return plan.changed
}
