// What an answer changes on the checklist. The reader only says where something stands; these
// rules decide, and only on words that are really there: an item is ticked when it was checked
// and is with the person, and is open again when it fails later.
import { randomUUID } from 'node:crypto'
import { sameName } from '../shared/agent-map/layers'
import type { MapArea, MapCheck } from '../shared/agent-map/types'
import { beginning } from './answer'
import { words } from './checklist'
import { givenTo, itemOwner, sections, under } from './item-state'
import { quote, waitsWith, type Found, type Read, type Said, type Texts } from './read-ask'
import type { Board, Chat } from './shared'

const NEW = 12
export type Turn = Texts & {
  /** When the turn began and when its words were said: news is never older than the work. */
  began: number
  at: number
}

const open = {
  proof: undefined,
  completed: undefined,
  ready: undefined,
  paused: undefined,
  waits: undefined,
  after: undefined
}
const unproven = {
  builtIn: undefined,
  installedIn: undefined,
  checked: undefined,
  reached: undefined,
  release: undefined,
  maker: undefined
}
const unasked = { question: undefined, asker: undefined }
function set(item: MapCheck, at: number, change: Partial<MapCheck>) {
  Object.assign(item, change, { updated: at, revision: item.revision + 1 })
}

/** Finished, checked and with the person: the proof is what they said, with their names. */
function tick(item: MapCheck, at: number, proof: string) {
  set(item, at, { ...open, ...unasked, state: 'done', completed: Date.now(), proof })
}
const says = (board: Board, id: string | undefined, said: string) =>
  `${board.nodes.find((x) => x.id === id)?.name ?? 'Director'}: “${said}”`
function proofOf(board: Board, item: MapCheck, reachedBy: string | undefined) {
  const { checked, reached, maker } = item
  if (!checked || checked === reached || maker === reachedBy) {
    const both = [...new Set([checked, reached])].filter(Boolean).join('” · “')
    return says(board, checked ? maker : reachedBy, both)
  }
  return `${says(board, maker, checked)} ${says(board, reachedBy, reached!)}`
}

function failed(item: MapCheck, r: Said, t: Turn) {
  const said = quote(r.words, t.answer, t.by === 'You' ? t.ask : '')
  if (said) {
    const before = item.state === 'done' || item.ready
    set(item, t.at, {
      ...open,
      ...unproven,
      ...unasked,
      state: 'open',
      progress: before ? `Failed later: “${said}”` : r.line || said
    })
  }
  return !!said
}

function finished(board: Board, n: Chat, item: MapCheck, r: Said, t: Turn) {
  const person = t.by === 'You' && quote(r.confirmed, t.ask)
  if (person) {
    tick(item, t.at, `You: “${person}”`)
    return true
  }
  const checked = quote(r.checked, t.answer)
  const saved = !r.later && !item.release ? quote(r.saved, t.answer) : ''
  const reached = quote(r.reached, t.answer) || saved
  if (!checked && !reached && !quote(r.words, t.answer)) {
    return false
  }
  const later = /^next$/i.test(r.later ?? '') ? 'next' : quote(r.later, t.answer, t.ask)
  const maker = (item.ready || item.waits) && item.maker ? item.maker : n.id
  // Who started the one that did it and passes it on has looked at it.
  const above = under(
    board,
    board.nodes.find((x) => x.id === maker),
    n.id
  )
  const passed = above && maker !== n.id
  Object.assign(item, {
    maker,
    checked: checked || item.checked,
    reached: later ? undefined : reached || item.reached,
    // A name that is known already stays: "next" says less.
    release: (later === 'next' && item.release) || later || (reached ? undefined : item.release)
  })
  if (item.reached && (item.checked || passed)) {
    const proof = proofOf(board, item, reached ? n.id : maker)
    tick(item, t.at, proof)
  } else {
    set(item, t.at, {
      ...open,
      ...unasked,
      state: item.release ? 'open' : 'doing',
      ready: !!item.release || undefined,
      waits: item.release ? undefined : 'Owner: check reported work',
      progress: r.line || item.progress
    })
  }
  return true
}

function asks(n: Chat, item: MapCheck, r: Said, t: Turn) {
  const said = waitsWith(r, t.answer)
  if (said && n.depth >= 2) {
    // A helper asks the one it works for, who may know the answer.
    set(item, t.at, { progress: `Asks: “${said}”` })
  } else if (said) {
    set(item, t.at, { question: said, asker: n.id, progress: r.line || item.progress })
  }
  return !!said
}

function working(board: Board, n: Chat, { area, item }: Found, r: Said, t: Turn) {
  const owner = itemOwner(board, area, item)
  // About somebody else's item the one who does it knows better.
  if (owner && owner !== n && n.depth < owner.depth) {
    return false
  }
  const again = item.ready && !t.answer && t.by === 'You'
  if ((item.ready && !again) || !quote(r.words, t.answer || t.ask)) {
    return false
  }
  set(item, t.at, {
    ...(again ? { ...open, ...unproven } : {}),
    ...(t.answer ? {} : unasked),
    state: 'doing',
    paused: undefined,
    assignee: givenTo(board, item).at(-1)?.id ?? n.id,
    progress: t.answer ? r.line || item.progress : item.progress
  })
  const current = board.nodes.find((x) => x.id === item.assignee)
  if (current && (current.kept || !current.parent)) {
    current.workingItem = item.id
  }
  return true
}

function settle(board: Board, n: Chat, found: Found, r: Said, t: Turn) {
  const { item } = found
  // Marked by a command in this very turn, or newer news is there: that stands.
  if ((item.marked ?? 0) >= t.began || (item.updated ?? 0) > t.at) {
    return false
  }
  if (r.state === 'failed') {
    return failed(item, r, t)
  }
  if (item.state === 'done' || (item.builtIn && r.state === 'finished')) {
    return false
  }
  return r.state === 'finished'
    ? finished(board, n, item, r, t)
    : r.state === 'asks'
      ? asks(n, item, r, t)
      : r.state === 'working' && working(board, n, found, r, t)
}

function section(board: Board, n: Chat, name = ''): MapArea {
  const mine = sections(board, n)
  const named = (n.parent ? mine : board.areas).find((a) => name && sameName(a.name, name))
  const area = named ?? mine[0]
  if (area) {
    return area
  }
  const made = { id: randomUUID(), name: n.name, manager: n.parent ? n.id : undefined, checks: [] }
  board.areas.push(made)
  return made
}

/**
 * A task name, not a chat line copied in: short, no question, not shouted. The reader is told the
 * same; this holds when it does not listen ("launch a swarm to finish up the tasks PLEASE" and
 * "THE ANTIVIRUS STOPS AND STARTS WITH DIRECTOR APP. FIX THIS" once became items).
 */
export function taskName(text: string) {
  const t = text.trim()
  const letters = t.replace(/[^A-Za-z]/g, '')
  const shouted =
    letters.length >= 8 && letters.replace(/[^A-Z]/g, '').length / letters.length > 0.5
  const orders = /^(?:launch|start|stop|kill|restart|install|tell|check|hurry|continue|please)\b/i
  return (
    t.length >= 3 &&
    t.length <= 80 &&
    t.split(/\s+/).length <= 12 &&
    !/[?!]/.test(t) &&
    !shouted &&
    !orders.test(t) &&
    !/\b(?:fuck\w*|shit\w*|wtf|bro|pls|please)\b/i.test(t)
  )
}

/** Work that was asked for and stands nowhere yet. */
function added(board: Board, n: Chat, rows: Read['fresh'], t: Turn) {
  for (const r of rows.filter((row) => taskName(row.text)).slice(0, NEW)) {
    const area = section(board, n, r.section)
    const matches = area.checks.filter(
      (item) => item.state !== 'done' && words(item.text) === words(r.text)
    )
    if (matches.length > 1) {
      continue
    }
    const item = matches[0] ?? {
      id: randomUUID(),
      text: r.text,
      state: 'open' as const,
      created: Date.now(),
      revision: 0
    }
    if (!matches.length) {
      area.checks.push(item)
    }
    settle(board, n, { area, item }, r, t)
  }
}

/** An update is out: exactly the items that went with it are with the person now. */
export function released(board: Board, name: string, how: string, at: number, ids?: string[]) {
  if (!name.trim() || sameName(name, 'next')) {
    return []
  }
  const there = board.areas
    .flatMap((a) => a.checks)
    .filter((c) => c.ready && !c.builtIn && c.state !== 'done' && sameName(c.release, name))
    .filter((c) => (c.updated ?? c.created ?? 0) <= at)
    .filter((c) => !ids || ids.includes(c.id))
  for (const c of there) {
    if (c.checked) {
      tick(c, at, [says(board, c.maker, c.checked), how].join(' '))
    } else {
      // With the person, but nobody has said that it was checked.
      set(c, at, { release: undefined, reached: how })
    }
  }
  return there
}

export function apply(board: Board, n: Chat, found: Found[], read: Read, t: Turn) {
  let touched = 0
  for (const r of read.items) {
    const x = found[r.n - 1]
    const area = x && board.areas.find((a) => a.checks.includes(x.item))
    if (!area) {
      continue
    }
    const here = { area, item: x.item }
    if (settle(board, n, here, r, t)) {
      touched++
      // What the Director noted before there was a manager for it goes to the one who does it.
      const own = sections(board, n)[0]
      if (n.depth === 1 && own && own !== area && area.manager !== n.id) {
        area.checks = area.checks.filter((c) => c !== x.item)
        own.checks.push(x.item)
      }
    }
  }
  if (n.depth <= 1 && t.ask) {
    added(board, n, read.fresh, t)
  }
  for (const { update, words: said } of read.out) {
    // The person may say it too: "I got it this morning."
    const [theirs, how] = [t.by === 'You' ? t.ask : '', quote(said, t.answer)]
    const told = how || quote(said, theirs)
    if (update && told && quote(update, t.answer, theirs)) {
      const ids = n.parent ? found.map(({ item }) => item.id) : undefined
      released(board, update, how ? says(board, n.id, how) : `You: “${told}”`, t.at, ids)
    }
  }
  n.loose = n.parent && !touched && !read.fresh.length && read.loose ? read.loose : undefined
}

/** The answer could not be read: its first sentence is the news of the one item it is on. */
export function plainNews(board: Board, n: Chat, t: Turn) {
  const on = board.areas
    .flatMap((a) => a.checks)
    .filter(
      (c) =>
        c.state !== 'done' &&
        (c.given?.includes(n.id) || (c.state === 'doing' && c.assignee === n.id))
    )
  if (on.length === 1 && (on[0].marked ?? 0) < t.began && (on[0].updated ?? 0) <= t.at) {
    set(on[0], t.at, { progress: beginning(t.answer).slice(1, -1) })
  }
}
