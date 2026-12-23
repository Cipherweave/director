// The commands of the checklist. The manager keeps its rows true with these; the app changes none
// by itself, and only the Director ticks done.
import { randomUUID } from 'node:crypto'
import { sameName } from '../shared/agent-map/layers'
import type { MapCheck } from '../shared/agent-map/types'
import type { flags } from './commands'
import { mark } from './item-mark'
import { updates } from './updates'
import { onlyInstall, readyBuild } from './ready-state'
import { itemMark, sections, todo } from './item-state'
import { waitFor } from './wait-for'
import type { Board, Chat } from './shared'
import { queueNews } from './news'
import { quoted, untagged } from './quoted'
import { link, unlink } from './item-given'
import { meant } from './item-words'
import { sentBack } from '../shared/agent-map/checklist-words'

const CLI = 'director orchestration checklist'
const TICKED =
  'The Director ticked this row done, so nothing changed: use --doing for new work on it, or --failed with what is wrong.'
/** A manager or the Director: a helper has one job and needs no list. */
export const keepsList = (n: Chat) => !n.observed && !n.helper && n.depth <= 1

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
  // 'none' clears a wait or an after-item, like empty words do.
  const word = (name: 'waits' | 'after') => {
    const said = arg(name, false)
    return said === 'none' ? '' : said
  }
  const waits = word('waits'),
    after = word('after')
  /** A tick stands: only new work or a failure, said as such, opens the row again. */
  const ticked = (item: MapCheck) => !!n.parent && item.state === 'done'
  const stands = (item: MapCheck) => ({ ...item, note: TICKED })
  const has = (name: string) => !!(arg as Partial<Arg>).has?.(name)
  const clearWait = has('clear-wait') || (has('waits') && !waits)
  const clearAfter = has('after') && !after
  if (waits) {
    named(board, waits)
  }
  if (clearWait || clearAfter) {
    const words = arg('clear-wait', false)
    const said = words && words !== 'yes' ? words : arg('item', false)
    const target = id
      ? board.areas.flatMap((a) => a.checks).find((x) => x.id === id)
      : said
        ? find(said)
        : undefined
    const verbs = ['doing', 'ready', 'done'].some((v) => arg(v, false))
    if (target && !verbs && !arg('set', false)) {
      if (ticked(target)) {
        return stands(target)
      }
      // Cleared where it stands: no move to open and back.
      Object.assign(target, {
        ...(clearWait ? { waits: undefined, waitsBy: undefined, waitsAt: undefined } : {}),
        ...(clearAfter ? { after: undefined } : {}),
        revision: target.revision + 1,
        updated: Date.now(),
        marked: Date.now()
      })
      return target
    }
    if (!target && !verbs && !arg('set', false)) {
      throw new Error(`Name the item: ${CLI} --clear-wait "words of the item"`)
    }
  }
  for (const tie of ['link', 'unlink'] as const) {
    const said = arg(tie, false)
    if (!said) {
      continue
    }
    if (n.depth >= 2) {
      throw new Error('Only the Director and managers link agents to items.')
    }
    const who = arg('agent')
    const helper = board.nodes.find(
      (x) => !x.archived && !x.removed && x.parent && (x.id === who || sameName(x.name, who))
    )
    if (!helper) {
      throw new Error('No agent has that name.')
    }
    const item = find(said)
    if (tie === 'link' && ticked(item)) {
      return stands(item)
    }
    if (tie === 'link') {
      link(item, helper)
    } else {
      unlink(item, helper)
    }
    return item
  }
  const failed = arg('failed', false)
  if (failed) {
    const item = find(failed)
    const why = arg('proof', false) || progress
    if (!why) {
      throw new Error('Say what is wrong with --proof.')
    }
    mark(board, n, item, 'open', { progress: `Failed: ${why}`, clearWait: true })
    item.failed = why
    return item
  }
  const begun = arg('started', false)
  if (begun) {
    // Work on it began, and nobody is on it now.
    const item = find(begun)
    if (ticked(item)) {
      return stands(item)
    }
    if (item.state !== 'done' && !item.ready) {
      mark(board, n, item, 'open', { progress })
    }
    item.started ??= Date.now()
    return item
  }
  for (const verb of ['doing', 'ready', 'done'] as const) {
    const said = arg(verb, false)
    if (!said) {
      continue
    }
    const item = find(said)
    // For everyone but the Director, done is finished and waiting for the check.
    const finished = verb === 'ready' || (verb === 'done' && !!n.parent)
    if (finished && ticked(item)) {
      return stands(item)
    }
    if (verb === 'doing' && onlyInstall(waits)) {
      // Built work that waits only for the install shows as a square, not as work in progress.
      throw new Error(
        'Waiting for the install is finished: use checklist --ready "words of the item" --proof "how it was checked".'
      )
    }
    if (finished) {
      if (waits || after) {
        throw new Error('Still waiting: finish that before marking it finished.')
      }
      const proof = arg('proof', false)
      return mark(board, n, item, 'open', {
        progress: progress || 'Finished, waiting for the check',
        builtIn: readyBuild(board, item, arg('in', false), proof),
        proof,
        release: arg('release', false),
        ready: true
      })
    }
    return mark(board, n, item, verb, {
      progress,
      waits,
      after,
      clearWait,
      clearAfter,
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
      return { dropped: t.id }
    }
    const state = arg('set')
    if (state !== 'doing' && state !== 'done' && state !== 'open') {
      throw new Error('Invalid state')
    }
    if (state !== 'doing' && ticked(t)) {
      return stands(t)
    }
    return mark(board, n, t, state, {
      progress,
      waits,
      after,
      clearWait,
      clearAfter,
      proof: state === 'done' ? arg('proof') : undefined
    })
  }
  if ((waits || after) && !arg('add', false)) {
    if (onlyInstall(waits)) {
      throw new Error(
        'Waiting for the install is finished: use checklist --ready "words of the item" --proof "how it was checked".'
      )
    }
    const row = find(arg('item'))
    if (ticked(row)) {
      return stands(row)
    }
    const item = mark(board, n, row, waits ? 'doing' : 'open', {
      progress,
      waits,
      after
    })
    return Object.assign(item, { waits: waits || undefined, after: after || undefined })
  }
  if (arg('release', false)) {
    return updates(board, arg)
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
    waitsBy: waits ? n.id : undefined,
    waitsAt: waits ? Date.now() : undefined,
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

/** The manager of a row that was sent back hears of it, and is woken like for any news. */
export function tellFailed(board: Board, n: Chat, arg: Arg, row: unknown) {
  if (!arg('failed', false)) {
    return
  }
  const item = row as MapCheck
  const area = board.areas.find((a) => a.checks.includes(item))
  const manager = board.nodes.find((x) => x.id === area?.manager && x.parent && !x.archived)
  if (manager && manager !== n) {
    queueNews(
      manager,
      sentBack(untagged(n.name), quoted(item.text, 90), quoted(item.progress ?? '', 300))
    )
  }
}

/**
 * A wait names who it waits for, so it can end by itself: the person ("Sam: the price"), an agent
 * ("Builder: merge first"), or a time ("until 2026-12-22"). The install is ready, not a wait.
 */
function named(board: Board, waits: string) {
  if (waitFor(board, waits) === 'other') {
    throw new Error(
      'Say who it waits for: "Name: what they must do" for the person or an agent, or "until 2026-12-22" for a time.'
    )
  }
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
