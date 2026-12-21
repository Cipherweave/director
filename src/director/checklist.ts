// The commands of the checklist, for an agent that wants to mark an item itself. Nobody has to:
// the app keeps the list from what the agents do and answer (keep-list.ts).
import { randomUUID } from 'node:crypto'
import { sameName } from '../shared/agent-map/layers'
import type { MapCheck } from '../shared/agent-map/types'
import type { flags } from './commands'
import { installedBuilds, packagedBuild } from './build-items'
import { mark } from './item-mark'
import { updates } from './updates'
import { onlyInstall, readyBuild } from './ready-state'
import { itemMark, openItems, sections, todo } from './item-state'
import type { Board, Chat } from './shared'

const CLI = 'director orchestration checklist'
const brief = (text: string, size: number) => {
  const line = text.replace(/["`$\\\s]+/g, ' ').trim()
  return line.length > size
    ? line.slice(0, line.lastIndexOf(' ', size) > 12 ? line.lastIndexOf(' ', size) : size)
    : line
}
const SHOWN = 8
/** A manager or the Director: a helper has one job and needs no list. */
export const keepsList = (n: Chat) => !n.observed && !n.helper && n.depth <= 1

export const NUDGE = 60000
/** At most once a minute, while an agent works and no item says on what: mark it, or ask. */
export function nudge(board: Board, n: Chat, now: number) {
  if (!keepsList(n) || n.workingSince == null) {
    return
  }
  const mine = sections(board, n)
  const items = openItems(board, n)
  // The Director also just talks with the person: it is asked only about a list of its own.
  if (
    (!n.parent && !items.length) ||
    mine.some((a) => a.checks.some((c) => c.state === 'doing' && !c.paused))
  ) {
    return
  }
  const marked = Math.max(
    0,
    ...mine.flatMap((a) => a.checks.map((c) => c.updated ?? c.completed ?? 0))
  )
  if (now - Math.max(n.workingSince, marked, n.nudged ?? 0) < NUDGE) {
    return
  }
  n.nudged = now
  const add = `${CLI} --add "what you are doing" --set doing`
  // A manager with one item left is working on that one: the app marks it and does not wait to be told.
  if (n.parent && items.length === 1 && !todo(items[0])) {
    mark(board, n, items[0], 'doing', {})
    return `Director marked "${brief(items[0].text, 60)}" as the item you are working on. If it is something else: ${add}`
  }
  return items.length
    ? `Mark the item you are working on: ${CLI} --doing "${brief(items[0].text, 60)}"${
        items.length > 1 ? ' (or the words of another open item)' : ''
      }. If none fits: ${add}`
    : `Your checklist has no item for this work. Add it: ${add}`
}

export const words = (text: string) =>
  text
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim()
/** The item these words mean. One clear best match, or a plain question with the choices. */
export function matching<T extends { text: string }>(items: T[], said: string, loose = true): T {
  const want = words(said)
  const list = items.map((item) => ({ item, text: words(item.text) }))
  for (const test of [
    (t: string) => t === want,
    (t: string) => t.startsWith(want) || want.startsWith(t),
    (t: string) => t.includes(want) || want.includes(t)
  ]) {
    const hit = list.filter((x) => x.text && want && test(x.text))
    if (hit.length === 1) {
      return hit[0].item
    }
  }
  const parts = [...new Set(want.split(' ').filter((w) => w.length > 2))]
  const score = (t: string) => {
    const have = new Set(t.split(' '))
    return parts.filter((w) => have.has(w)).length / Math.max(1, parts.length)
  }
  const ranked = list
    .map((x) => ({ ...x, score: score(x.text) }))
    .toSorted((a, b) => b.score - a.score)
  if (loose && ranked[0]?.score >= 0.5 && ranked[0].score > (ranked[1]?.score ?? 0)) {
    return ranked[0].item
  }
  const choices = items.slice(0, SHOWN).map((c) => `"${brief(c.text, 60)}"`)
  throw new Error(
    choices.length
      ? `No single item matches "${brief(said, 60)}". Open items: ${choices.join(', ')}.`
      : `No open item matches. Add it: ${CLI} --add "${brief(said, 60)}" --set doing.`
  )
}

/** The item these words mean, looked for in the own sections first (the Director may mean any). */
function meant(reach: Board['areas'][], said: string) {
  const all = reach.map((areas) => areas.flatMap((a) => a.checks).filter((c) => !todo(c)))
  // Items still to do first: an older finished one with the same words is not meant.
  const look = (loose: boolean) =>
    all.map((list) => {
      const left = list.filter((c) => c.state !== 'done')
      return () => matching(left, said, loose)
    })
  const before = () => {
    const item = all.at(-1)!.findLast((c) => c.state === 'done' && words(c.text) === words(said))
    if (!item) {
      throw new Error('Not finished before.')
    }
    return item
  }
  let problem: unknown
  for (const find of [...look(false), before, ...look(true)]) {
    try {
      return find()
    } catch (err) {
      problem = err
    }
  }
  throw problem
}

type Arg = ReturnType<typeof flags>

export function checklist(board: Board, n: Chat, arg: Arg) {
  const id = arg('id', false)
  const progress = arg('progress', false)
  const find = (said: string) => {
    const home = n.depth >= 2 ? (board.nodes.find((x) => x.id === n.parent) ?? n) : n
    const named = arg('area', false)
    const mine = named ? board.areas.filter((a) => sameName(a.name, named)) : sections(board, home)
    return meant(n.parent || named ? [mine] : [mine, board.areas], said)
  }
  const waits = arg('waits', false),
    after = arg('after', false)
  for (const verb of ['doing', 'ready', 'done'] as const) {
    const said = arg(verb, false)
    if (!said) {
      continue
    }
    const item = find(said)
    if (verb === 'doing' && onlyInstall(waits)) {
      // Built work that waits only for the install shows as a square, not as work in progress.
      throw new Error(
        'Waiting for the install is ready: use checklist --ready "words of the item" --in COMMIT --proof "test that passed".'
      )
    }
    if (verb === 'ready' && (waits || after)) {
      throw new Error('Still waiting: finish that before marking it ready.')
    }
    const builtIn =
      verb === 'ready' ? readyBuild(board, item, arg('in', false), arg('proof', false)) : undefined
    if (verb === 'ready') {
      const made = mark(board, n, item, 'open', {
        progress: progress || 'Built and tested, waiting for installation',
        builtIn,
        proof: arg('proof', false),
        release: arg('release', false),
        ready: true
      })
      // Already in the running version: it is installed now, not at the next start.
      installedBuilds([{ board } as never], packagedBuild())
      return made
    }
    return verb === 'ready'
      ? mark(board, n, item, 'open', {
          progress: progress || 'Built and tested, waiting for installation',
          builtIn,
          proof: arg('proof', false),
          release: arg('release', false),
          ready: true
        })
      : mark(board, n, item, verb, {
          progress,
          waits,
          after,
          proof: verb === 'done' ? arg('proof') : undefined
        })
  }
  if (id) {
    const t = board.areas.flatMap((a) => a.checks).find((x) => x.id === id)
    const revision = arg('revision', false)
    if (!t || (revision && Number(revision) !== t.revision)) {
      throw new Error('Read the current checklist and revision.')
    }
    if (todo(t)) {
      throw new Error('Use the program’s own todo tool to edit this item.')
    }
    if (arg('drop', false) === 'yes') {
      for (const area of board.areas) {
        area.checks = area.checks.filter((x) => x !== t)
      }
      return { dropped: id }
    }
    const state = arg('set')
    if (state !== 'doing' && state !== 'done' && state !== 'open') {
      throw new Error('Invalid state')
    }
    return mark(board, n, t, state, {
      progress,
      waits,
      after,
      proof: state === 'done' ? arg('proof') : undefined
    })
  }
  if ((waits || after) && !arg('add', false)) {
    const item = mark(board, n, find(arg('item')), waits ? 'doing' : 'open', {
      progress,
      waits,
      after
    })
    return Object.assign(item, { waits: waits || undefined, after: after || undefined })
  }
  if (arg('release', false) || arg('out', false)) {
    return updates(board, n, arg)
  }
  const text = arg('add', false)
  const to = arg('manager', false)
  if (to) {
    return moveSection(board, n, arg('area'), to)
  }
  if (!text) {
    return board.areas.map((a) => ({
      ...a,
      checks: a.checks.map((c) => ({ ...c, mark: itemMark(board, a, c) }))
    }))
  }
  const boss = n.depth >= 2 ? board.nodes.find((x) => x.id === n.parent) : n
  const name = arg('area', false) || sections(board, boss ?? n)[0]?.name || (boss ?? n).name
  const owner = arg('assign', false) || n.id
  if (!board.nodes.some((x) => x.id === owner)) {
    throw new Error('Unknown assignee')
  }
  const state = arg('set', false)
  if (state && state !== 'doing' && state !== 'open') {
    throw new Error('Invalid state')
  }
  const item: MapCheck = {
    id: randomUUID(),
    text,
    state: 'open',
    why: arg('why', false) || undefined,
    doneWhen: arg('done-when', false) || undefined,
    files: arg('files', false) || undefined,
    waits: waits || undefined,
    after: after || undefined,
    assignee: owner,
    created: Date.now(),
    revision: 0
  }
  let area = board.areas.find((a) => sameName(a.name, name))
  if (!area) {
    const manager = board.nodes.find((x) => x.depth === 1 && sameName(x.name, name) && !x.archived)
    area = {
      id: randomUUID(),
      name,
      manager: manager?.id ?? (n.depth === 1 ? n.id : (n.parent ?? undefined)),
      checks: []
    }
    board.areas.push(area)
  }
  area.checks.push(item)
  return state === 'doing' ? mark(board, n, item, 'doing', { progress }) : item
}

/** A section goes to another manager with everything in it; who gives it up keeps the rest. */
function moveSection(board: Board, n: Chat, name: string, to: string) {
  if (n.parent) {
    throw new Error('Only the Director manages the team.')
  }
  const area = board.areas.find((a) => sameName(a.name, name))
  const manager = board.nodes.find(
    (x) => x.depth === 1 && !x.archived && !x.observed && (x.id === to || sameName(x.name, to))
  )
  if (!area || !manager) {
    throw new Error(`${area ? 'No manager' : 'No section'} has that name.`)
  }
  area.manager = manager.id
  // The empty section the manager started with has nothing to show beside the one it got.
  board.areas = board.areas.filter(
    (a) => a === area || a.manager !== manager.id || a.checks.length > 0
  )
  return { area: area.name, manager: manager.name }
}
