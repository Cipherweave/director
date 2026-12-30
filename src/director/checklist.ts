// The commands of the checklist. Whoever keeps a section sets its rows with these; the app changes
// none by itself.
import { randomUUID } from 'node:crypto'
import { sameName } from '../shared/agent-map/layers'
import type { MapCheck } from '../shared/agent-map/types'
import type { flags } from './commands'
import { readBoardFacts } from './board-index'
import { doneRow, mark } from './item-mark'
import { updates } from './updates'
import { onlyInstall, readyBuild } from './ready-state'
import { atWork, isCommand, itemMark, sections, todo } from './item-state'
import { onHold, waitAgent, waitFor } from './wait-for'
import type { Board, Chat } from './shared'
import { link, unlink } from './item-given'
import { meant } from './item-words'

const CLI = 'director orchestration checklist'

type Arg = ReturnType<typeof flags>

function changed({
  id,
  text,
  state,
  revision,
  ready,
  started,
  waits,
  after,
  failed,
  progress,
  builtIn,
  proof,
  release
}: MapCheck) {
  return {
    id,
    text,
    state,
    revision,
    ready,
    started,
    waits,
    after,
    failed,
    progress,
    builtIn,
    proof,
    release
  }
}

export function checklist(board: Board, n: Chat, arg: Arg) {
  const id = arg('id', false)
  const progress = arg('progress', false)
  const reply = (item: MapCheck, action: string, waits?: string) => {
    const agent = waits ? waitAgent(board, n, waits) : undefined
    const message = [
      item.ready && `Still ready.${progress ? ' Note saved.' : action ? ` ${action}` : ''}`,
      agent &&
        agent.id !== n.parent &&
        ['Idle', 'Done', 'Stopped', 'Paused'].includes(agent.state) &&
        !atWork(board, agent.id) &&
        `${agent.name} is at rest: write to it, nobody else will.`,
      // The app carries no message: without this the one above never learns that somebody waits.
      agent &&
        agent.id === n.parent &&
        `${agent.name} does not hear of this wait from the app${n.agent === 'claude' ? ': ask with SendMessage now' : ''}.`
    ]
      .filter(Boolean)
      .join(' ')
    return { ...changed(item), ...(message ? { message } : {}) }
  }
  const find = (said: string) => {
    const home = n.depth >= 2 ? (board.nodes.find((x) => x.id === n.parent) ?? n) : n
    const named = arg('area', false)
    const mine = named ? board.areas.filter((a) => sameName(a.name, named)) : sections(board, home)
    const places = n.parent || named ? [mine] : [mine, board.areas]
    // The list an agent is shown of its rows names each by its id too.
    const own = places.flat().flatMap((a) => a.checks)
    return own.find((x) => x.id === said) ?? meant(places, said)
  }
  // 'none' clears a wait or an after-item, like empty words do.
  const word = (name: 'waits' | 'after') => {
    const said = arg(name, false)
    return said === 'none' ? '' : said
  }
  const waits = word('waits'),
    after = word('after')
  const has = (name: string) => !!(arg as Partial<Arg>).has?.(name)
  const clearWait = has('clear-wait') || (has('waits') && !waits)
  const clearAfter = has('after') && !after
  // From below a hold is lifted only with the words of the one who allowed it.
  const mayLift = (item?: MapCheck, ends = false) => {
    if (!item || !n.parent || !(ends || waits || clearWait) || !onHold(board, item)) return
    if (!ends && clearWait && arg('proof', false)) return
    const by = board.nodes.find((x) => x.id === item.waitsBy)?.name
    throw new Error(
      `${by} put this row on hold. When ${by} or the person says it may go on: ${CLI} --clear-wait "words of the item" --proof "their words"`
    )
  }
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
    mayLift(target)
    if (target && !verbs && !arg('set', false)) {
      // Cleared where it stands: no move to open and back.
      Object.assign(target, {
        ...(clearWait ? { waits: undefined, waitsBy: undefined, waitsAt: undefined } : {}),
        ...(clearAfter ? { after: undefined } : {}),
        revision: target.revision + 1,
        updated: Date.now(),
        marked: Date.now()
      })
      return changed(target)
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
      (x) =>
        !x.archived &&
        !x.removed &&
        !isCommand(x) &&
        x.parent &&
        (x.id === who || sameName(x.name, who))
    )
    if (!helper) {
      throw new Error('No agent has that name.')
    }
    const item = find(said)
    if (tie === 'link') {
      link(item, helper)
    } else {
      unlink(board, item, helper)
    }
    return changed(item)
  }
  const failed = arg('failed', false)
  if (failed) {
    const item = find(failed)
    const why = arg('proof', false)
    if (!why) {
      throw new Error('Say what is wrong with --proof.')
    }
    mark(board, n, item, 'open', { progress: `Failed: ${why}`, clearWait: true, failure: true })
    item.failed = why
    return changed(item)
  }
  const begun = arg('started', false)
  if (begun) {
    // Work on it began, and nobody is on it now.
    const item = find(begun)
    if (item.state === 'done') {
      throw new Error(doneRow)
    }
    mark(board, n, item, 'open', { progress })
    item.started ??= Date.now()
    return reply(item, '')
  }
  for (const verb of ['doing', 'ready', 'done'] as const) {
    const said = arg(verb, false)
    if (!said) {
      continue
    }
    const item = find(said)
    mayLift(item, verb === 'done' && n.depth < 2)
    // A helper keeps no section: its done is ready, for its manager to see.
    const finished = verb === 'ready' || (verb === 'done' && n.depth >= 2)
    if (verb === 'doing' && !item.ready && onlyInstall(waits)) {
      // Built work that waits only for the install shows as a square, not as work in progress.
      throw new Error(
        'Waiting for the install is finished: use checklist --ready "words of the item".'
      )
    }
    if (finished) {
      if (waits || after) {
        throw new Error('Still waiting: finish that before marking it finished.')
      }
      const proof = arg('proof', false)
      return changed(
        mark(board, n, item, 'open', {
          progress: progress || 'Finished',
          builtIn: readyBuild(board, item, arg('in', false)),
          proof,
          release: arg('release', false),
          ready: true
        })
      )
    }
    const result = mark(board, n, item, verb, {
      progress,
      waits,
      after,
      clearWait,
      clearAfter,
      proof: verb === 'done' ? arg('proof', false) : undefined
    })
    return reply(result, waits || after ? 'Wait saved.' : '', waits)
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
      mayLift(t, true)
      for (const area of board.areas) {
        area.checks = area.checks.filter((x) => x !== t)
      }
      return { dropped: t.id }
    }
    const state = arg('set')
    mayLift(t, state === 'done')
    if (state !== 'doing' && state !== 'done' && state !== 'open') {
      throw new Error('Invalid state')
    }
    const result = mark(board, n, t, state, {
      progress,
      waits,
      after,
      clearWait,
      clearAfter,
      proof: state === 'done' ? arg('proof', false) : undefined
    })
    return reply(result, waits || after ? 'Wait saved.' : '', waits)
  }
  if ((waits || after) && !arg('add', false)) {
    const target = find(arg('item'))
    mayLift(target)
    if (!target.ready && onlyInstall(waits)) {
      throw new Error(
        'Waiting for the install is finished: use checklist --ready "words of the item".'
      )
    }
    const item = mark(
      board,
      n,
      target,
      waits && !target.ready ? 'doing' : target.ready ? target.state : 'open',
      {
        progress,
        waits,
        after
      }
    )
    if (n.parent && onHold(board, item)) item.after = after || undefined
    else Object.assign(item, { waits: waits || undefined, after: after || undefined })
    return reply(item, 'Wait saved.', waits)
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
    return readBoardFacts(board, () =>
      board.areas.map((a) => ({
        ...a,
        checks: a.checks.map((c) => ({ ...c, mark: itemMark(board, a, c) }))
      }))
    )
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
  const result =
    state === 'doing' ? mark(board, n, item, 'doing', { progress, waits, after }) : item
  return reply(result, '', waits)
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
