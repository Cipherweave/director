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
import { answerMessages, checklistManager, selectMessages } from './checklist-messages'

const CLI = 'director orchestration checklist'

type Arg = ReturnType<typeof flags>
const options = new Set(
  'add agent after area assign clear-wait doing done done-when drop failed files id in item link live manager message no-task progress proof ready release revision set started take task-of unlink waits why'
    .split(' ')
    .map((name) => `--${name}`)
)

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

/** A built row either gets its last look now, or says which version has to be live for it. */
function nextLook({ release, checked }: MapCheck) {
  if (!release) {
    return 'Look at it now and mark it --done. Can only an update show it? Then add --release "version" --proof "how it was checked": it rests until that version is live.'
  }
  return checked
    ? `It rests until ${release} is live. Once it is: checklist --release "${release}" --live yes.`
    : 'Say how it was checked with --proof: only then it rests until that version is live.'
}

export function checklist(board: Board, n: Chat, arg: Arg) {
  for (const name of arg.names?.() ?? []) {
    if (!options.has(name)) throw new Error(`Unknown option ${name}.`)
  }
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
  const text = arg('add', false)
  const taskOf = arg('task-of', false)
  const noTask = arg('no-task', false)
  const ids = arg.all?.('message') ?? []
  if (taskOf || noTask || ids.length) {
    if ([text, taskOf, noTask].filter(Boolean).length !== 1) {
      throw new Error('Use one of --add, --task-of or --no-task.')
    }
    if (!checklistManager(n)) throw new Error('Only a manager can answer these messages.')
    const allowed = text
      ? [
          '--message',
          '--add',
          '--area',
          '--manager',
          '--assign',
          '--after',
          '--waits',
          '--set',
          '--why',
          '--done-when',
          '--files',
          '--progress'
        ]
      : taskOf
        ? ['--message', '--task-of']
        : ['--message', '--no-task']
    if (arg.names?.().some((flag) => !allowed.includes(flag))) {
      throw new Error('Use only options for this message answer.')
    }
  }
  if (taskOf || noTask) {
    if (!ids.length) throw new Error('Name the message with --message ID.')
    const messages = selectMessages(n, ids)
    const row = taskOf ? find(taskOf) : undefined
    if (row) {
      row.requests = [...(row.requests ?? []), ...messages.map(({ from, at }) => ({ from, at }))]
      row.revision++
    }
    answerMessages(n, messages)
    return { answered: messages.map((m) => m.id), item: row?.id }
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
      const built = mark(board, n, item, 'open', {
        progress: progress || 'Finished',
        builtIn: readyBuild(board, item, arg('in', false)),
        proof,
        release: arg('release', false),
        ready: true
      })
      return { ...changed(built), ...(n.depth < 2 ? { message: nextLook(built) } : {}) }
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
    return updates(board, n, arg)
  }
  const to = arg('manager', false)
  if (to && !text) {
    return moveSection(board, n, arg('area'), to)
  }
  if (!text && progress) {
    // Only a note: the row stays as it is. The list as an answer would look as if it was saved.
    const item = find(arg('item'))
    if (todo(item)) throw new Error('Use the program’s own todo tool to edit this item.')
    Object.assign(item, { progress, said: Date.now(), saidBy: n.id })
    item.revision++
    return reply(item, 'Note saved.')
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
  const areaName = arg('area', false)
  const assign = arg('assign', false)
  const managers = board.nodes.filter(
    (x) => x.depth === 1 && checklistManager(x) && !x.archived && !x.removed && !x.retired
  )
  const getManager = (name: string) => {
    const manager = managers.find((x) => x.id === name || sameName(x.name, name))
    if (manager) return manager
    const names = managers.map((x) => x.name).join(', ')
    throw new Error(
      `No manager named "${name}". ${names ? `Managers: ${names}.` : 'There are no managers.'}`
    )
  }
  const namedArea = areaName && board.areas.find((a) => sameName(a.name, areaName))
  const targets = [to, assign, namedArea ? '' : areaName].filter(Boolean).map(getManager)
  const areaOwner = namedArea ? managers.find((x) => x.id === namedArea.manager) : undefined
  const target = targets[0] ?? areaOwner
  if (targets.some((x) => x !== target) || (namedArea && targets.length && areaOwner !== target)) {
    throw new Error('Name one manager or one of their sections.')
  }
  const home = target ?? boss ?? n
  const existing = namedArea || sections(board, home)[0]
  const owner = target?.id ?? n.id
  const messages = !target || target === n ? selectMessages(n, ids) : []
  if (ids.length && !messages.length) throw new Error('Answer messages on your own checklist.')
  const requests = messages.map(({ from, at }) => ({ from, at }))
  if (!requests.length && target && target !== n) requests.push({ from: n.name, at: Date.now() })
  const state = arg('set', false)
  if (state && state !== 'doing' && state !== 'open') {
    throw new Error('Invalid state')
  }
  if (state === 'doing' && n.parent && target && target !== n) {
    throw new Error('Only that manager or the Director can say that it works on a row.')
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
    requests: requests.length ? requests : undefined,
    created: Date.now(),
    revision: 0
  }
  const area = existing || {
    id: randomUUID(),
    name: home.name,
    manager: home.parent ? home.id : undefined,
    checks: []
  }
  if (!existing) board.areas.push(area)
  area.checks.push(item)
  const result =
    state === 'doing' ? mark(board, n, item, 'doing', { progress, waits, after }) : item
  answerMessages(n, messages)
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
