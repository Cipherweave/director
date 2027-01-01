import type { MapCheck } from '../shared/agent-map/types'
import { atWorkNow, sameName } from '../shared/agent-map/layers'
import { cutNote } from './checklist-context'
import { checklistManager, startChecklistInbox, messageNote } from './checklist-messages'
import { readBoardFacts } from './board-index'
import { atWork, helperOnRow, isCommand, sections, waiter } from './item-state'
import { untagged } from './quoted'
import { reloadText } from './readback'
import type { Board, Chat } from './shared'
import { asksOnly, onHold, waitAgent, waitFor, waitsUntil } from './wait-for'

const intro = 'On your checklist and not finished:'
const instructions =
  'A row is finished when it is live, was seen working and is marked done; begin the ones not begun yet too. A row waits only when somebody told you to wait with it or to leave it for later, or when something is missing that you cannot get yourself. Then say what: checklist --waits "Name: what" --item "words of the row", or --waits "until 18:30". Built, and only a version that is not live yet can show it: checklist --ready "words of the row" --release "version" --proof "how it was checked".'
const askedLine =
  'Look at the wait you set. Were you told to wait for that answer, or is the choice left to somebody else? Then keep it and rest: never answer for them, also not with a likely answer. Is it only your own wish to report, to ask whether to go on, or to be careful? Then end it and go on: checklist --clear-wait "words of the row".'
const stopLine = 'Stopped with unfinished tasks'
const interval = 10 * 60_000
/** Held this often without a tool in between, or this often without any row moved: then it is told
 *  again only after 10, 20, 40 and at most every 60 minutes, until a row moves. No circle, no end. */
const HELD = 3
const UNMOVED = 10
/** A wait it set itself is named again after 10, 20 and 40 minutes, then it counts as a real one. */
const NAMED = 3
const oneLine = (text: string) =>
  untagged(text)
    .replace(/[\r\n\u2028\u2029]+/g, ' ')
    .trim()

type Wait = { key: string; fact?: string; still: () => boolean }
type Tracked = { waits: Wait[]; sentAt?: number }
type AgentWait = { key: string; worked: boolean; ended: boolean }
type Run = {
  interrupted?: boolean
  sent: number
  /** Times it was held since a row last moved, and how often it was told again after that. */
  held: number
  later: number
  again?: number
  reason?: string
  signature?: string
  waits: Map<string, Tracked>
  /** Rows whose own wait was named to it since the last message: once, never in a circle. */
  asked: Set<string>
  /** The same rows at rest: when it was named last, and how often the app came back to it. */
  named: Map<string, { at: number; again: number }>
  agents: Map<string, AgentWait>
}
const runs = new WeakMap<Chat, Run>()
const manager = (n: Chat) => !!n.parent && checklistManager(n)
function run(n: Chat) {
  let value = runs.get(n)
  if (!value) {
    value = {
      sent: 0,
      held: 0,
      later: 0,
      waits: new Map(),
      asked: new Set(),
      named: new Map(),
      agents: new Map()
    }
    runs.set(n, value)
  }
  return value
}

const eligible = (n: Chat) =>
  manager(n) &&
  !n.reloading &&
  !n.closing &&
  !n.archived &&
  !n.removed &&
  !n.retired &&
  !n.held &&
  !n.broken &&
  !n.question &&
  !n.pending &&
  !n.trouble &&
  !['Paused', 'Failed', 'Stopped', 'Connection lost', 'Waiting for you'].includes(n.state)

const open = (row: MapCheck) => row.state !== 'done'
const ownRows = (board: Board, n: Chat) => sections(board, n).flatMap((area) => area.checks)

function blockers(board: Board, n: Chat, row: MapCheck, now: number, programs: number): Wait[] {
  const found: Wait[] = []
  const kind = waitFor(board, row.waits, now)
  const agent = waitAgent(board, n, row.waits, kind)
  const parent = agent && agent.id === n.parent
  if (
    parent ||
    kind === 'person' ||
    onHold(board, row, now) ||
    row.question ||
    waiter(board, row)
  ) {
    found.push({ key: 'person', still: () => true })
  }
  // Built and checked as far as it goes: the last look needs a version that is not live yet.
  if (row.ready && row.release && row.checked && !row.installedIn) {
    found.push({
      key: 'version',
      fact: `${oneLine(row.release)} is live. Look at it now, then --done with what you saw, or --failed.`,
      still: () => !row.installedIn
    })
  }
  if (kind === 'program' && programs > 0) {
    const jobs = board.nodes.filter(
      (child) =>
        child.parent === n.id &&
        child.observed &&
        !child.archived &&
        !child.retired &&
        !child.removed &&
        child.state === 'Working'
    )
    const known = jobs.length === programs
    found.push({
      key: `program:${row.waits}`,
      fact: known ? 'the background work has ended.' : undefined,
      still: () =>
        !known ||
        jobs.some((job) => job.state === 'Working' && !job.archived && !job.retired && !job.removed)
    })
  }
  if (kind === 'time') {
    const until = waitsUntil(row.waits, row.waitsAt ?? row.created ?? row.started ?? now)
    if (until !== undefined && until > now) {
      const time = new Date(until).toLocaleTimeString('en-GB', {
        hour: '2-digit',
        minute: '2-digit'
      })
      found.push({ key: `time:${row.waits}`, fact: `it is ${time}.`, still: () => false })
    }
  }
  const agents = run(n).agents
  if (agent && !parent) {
    const key = `agent:${row.waits}:${row.waitsAt ?? ''}:${agent.id}`
    const old = agents.get(row.id)
    const wait = old?.key === key ? old : { key, worked: false, ended: false }
    const working = atWork(board, agent.id)
    wait.worked ||= working
    wait.ended ||= !working && wait.worked
    agents.set(row.id, wait)
    if (!wait.ended) {
      found.push({
        key: `agent:${row.waits}`,
        fact: `${oneLine(agent.name)} is at rest now.`,
        still: () =>
          !wait.ended && (!wait.worked || (!agent.archived && !agent.removed && !agent.retired))
      })
    }
  } else {
    agents.delete(row.id)
  }
  if (row.after) {
    const dependency = board.areas
      .flatMap((a) => a.checks)
      .find(
        (other) => other !== row && (other.id === row.after || sameName(other.text, row.after!))
      )
    if (dependency && dependency.state !== 'done') {
      found.push({
        key: `after:${row.after}`,
        fact: `the row "${oneLine(dependency.text)}" is done.`,
        still: () => dependency.state !== 'done'
      })
    }
  }
  for (const helper of helperOnRow(board, n, row)) {
    found.push({
      key: `helper:${helper.id}`,
      fact: `your helper ${oneLine(helper.name)} has ended.`,
      still: () => atWork(board, helper.id)
    })
  }
  return found
}

export function finishActivity(n: Chat, event: string, prompt?: string) {
  if (!manager(n)) return
  const state = run(n)
  if (event === 'Interrupt' || event === 'StopFailure') {
    state.interrupted = true
    return
  }
  if (
    event === 'UserPromptSubmit' ||
    event === 'PreToolUse' ||
    event === 'PostToolUse' ||
    event === 'PostToolUseFailure'
  ) {
    if (event === 'UserPromptSubmit') {
      if (state.reason && prompt?.includes(state.reason.trim())) return
      state.interrupted = false
      state.reason = undefined
      if (!prompt || !reloadText(prompt)) state.asked.clear()
    }
    state.sent = 0
    n.unfinished = undefined
  }
}

export function mayWake(n: Chat) {
  const state = runs.get(n)
  return eligible(n) && !state?.interrupted && !n.unfinished
}

/** Read by the window, which has only the board: never from this program's own memory. */
export function finishStatus(board: Board, n: Chat) {
  // At work its row says what it does; what is still open is said once it rests.
  if (atWorkNow(n)) return
  const count = n.checklistInbox?.pending.length ?? 0
  if (count) return `${count} message${count === 1 ? '' : 's'} without a row`
  return n.unfinished && eligible(n) && ownRows(board, n).some(open) ? stopLine : undefined
}

export function finishHook(
  board: Board,
  n: Chat,
  fields: Record<string, unknown>,
  now = Date.now()
) {
  if (!manager(n) || fields.agent_id != null) return
  const event = fields.hook_event_name
  if (event !== 'Stop') {
    if (typeof event === 'string')
      finishActivity(n, event, typeof fields.prompt === 'string' ? fields.prompt : undefined)
    return
  }
  const state = run(n)
  if (!eligible(n) || state.interrupted) return
  const pending = (startChecklistInbox(n, now)?.pending ?? []).filter((m) => !m.held)
  const note = messageNote(
    pending,
    n.agent === 'codex' ? 2500 : 10000,
    n.agent === 'codex' ? Buffer.byteLength : (s) => s.length
  )
  if (note?.shown.length) {
    for (const m of note.shown) m.held = true
    return (state.reason = note.text)
  }
  const reason = left(board, n, now, n.agent === 'claude' ? Number(fields.background_count) : 0)
  if (!reason) return
  if (state.sent >= HELD || state.held >= UNMOVED) {
    n.unfinished = true
    state.again = now + Math.min(2 ** state.later * interval, 6 * interval)
    state.later++
    return
  }
  state.sent++
  state.held++
  return (state.reason = reason)
}

/** What it can go on with now, as it is told; nothing when all is done or truly waits. */
function left(board: Board, n: Chat, now: number, programs: number) {
  return readBoardFacts(board, () => leftNow(board, n, now, programs))
}
function leftNow(board: Board, n: Chat, now: number, programs: number) {
  const state = run(n)
  const rows = ownRows(board, n)
  const signature = JSON.stringify(
    rows.map((row) => [
      row.id,
      row.revision,
      row.started,
      row.state,
      row.ready,
      row.installedIn,
      row.failed,
      row.text,
      row.waits,
      row.after,
      row.question,
      row.progress,
      row.given
    ])
  )
  if (signature !== state.signature) {
    // The first look after the app opened again is no move of a row.
    if (state.signature !== undefined) n.unfinished = undefined
    Object.assign(state, { signature, sent: 0, held: 0, later: 0 })
  }
  const asks = (row: MapCheck) =>
    row.waitsBy === n.id && asksOnly(board, row) && !waiter(board, row) && !state.asked.has(row.id)
  const list = rows.filter(open).filter((row) => {
    const waits = blockers(board, n, row, now, programs)
    state.waits.set(row.id, { ...state.waits.get(row.id), waits })
    return !waits.length || (asks(row) && waits.every((wait) => wait.key === 'person'))
  })
  if (!list.length) {
    state.sent = 0
    n.unfinished = undefined
    return
  }
  // Leave room for the instructions and at least one complete row ID.
  const cap = n.agent === 'codex' ? 2500 : 10_000
  const size = n.agent === 'codex' ? Buffer.byteLength : (s: string) => s.length
  const lines: string[] = []
  const named: string[] = []
  const own = list.filter(asks)
  const last = own.length ? `${instructions}\n${askedLine}` : instructions
  let used = size(intro) + size(last) + 2
  const perRow = Math.floor((cap - used) / list.length)
  for (const row of list) {
    const id = oneLine(row.id)
    const note = oneLine([row.failed, row.progress, row.proof].filter(Boolean).join(' · '))
    let words = oneLine(row.text)
    let line = `${words} | ${id}`
    const room = Math.max(80, perRow)
    while (size(line) >= room && words.length > 1) {
      words = words.slice(0, Math.floor(words.length * 0.8))
      line = `${words}… | ${id}`
    }
    if (own.includes(row)) {
      const [before, after] = [' | You set the wait "', '" yourself.']
      const most = Math.min(120, room - size(line) - size(before + after))
      const wait = oneLine(row.waits!).replaceAll('"', "'")
      line += before + cutNote(wait, size, Math.max(size('…'), most)) + after
    }
    const noteRoom = Math.min(250, room - size(line) - 4)
    if (note && noteRoom >= size('…')) line += ' | ' + cutNote(note, size, noteRoom)
    if (size(line) + used + 1 > cap) break
    lines.push(line)
    named.push(row.id)
    used += size(line) + 1
  }
  if (!lines.length) return
  for (const row of own.filter((row) => named.includes(row.id))) {
    state.asked.add(row.id)
    state.named.set(row.id, { at: now, again: state.named.get(row.id)?.again ?? 0 })
  }
  return [intro, ...lines, last].join('\n')
}

export function wakeManagers(
  board: Board,
  free: (n: Chat) => boolean,
  send: (n: Chat, text: string) => boolean,
  now = Date.now()
) {
  // One look at the board for all rows of all managers: this comes round every few seconds.
  const found = readBoardFacts(
    board,
    () =>
      new Map(
        board.nodes.filter(manager).map((n) => {
          const rows = ownRows(board, n).filter(open)
          return [n, rows.map((row) => ({ row, waits: blockers(board, n, row, now, 0) }))]
        })
      )
  )
  for (const [n, seen] of found) {
    if (!eligible(n) && !n.question && !n.pending) continue
    const state = run(n)
    if (state.interrupted) continue
    if (n.unfinished) {
      if (n.state === 'Working' || n.state === 'Waiting' || now < (state.again ?? 0)) continue
      const jobs = board.nodes.filter(
        (c) => c.parent === n.id && isCommand(c) && c.state === 'Working' && !c.archived
      )
      const reason = left(board, n, now, jobs.length)
      if (!reason) n.unfinished = undefined
      if (!reason || !eligible(n) || !free(n)) continue
      state.reason = reason
      if (send(n, reason)) {
        // One more time held, then it rests until the next, longer time.
        state.sent = HELD - 1
        state.held = Math.min(state.held, UNMOVED - 1)
        n.unfinished = undefined
      }
      continue
    }
    const rows = seen.map(({ row }) => row)
    const ids = new Set(rows.map((row) => row.id))
    for (const id of state.agents.keys()) {
      if (!ids.has(id)) state.agents.delete(id)
    }
    const next = new Map<string, Tracked>()
    const notices: { line: string; tracked: Tracked }[] = []
    for (const { row, waits } of seen) {
      const old = state.waits.get(row.id)
      waits.push(
        ...(old?.waits.filter((wait) => wait.key === `program:${row.waits}` && wait.still()) ?? [])
      )
      const tracked = { waits, sentAt: old?.sentAt }
      next.set(row.id, tracked)
      if (!old || waits.length || now - (old.sentAt ?? -Infinity) < interval) continue
      const ended = old.waits.find(
        (wait) =>
          wait.fact &&
          !wait.still() &&
          (wait.key === 'version' ||
            wait.key.startsWith('helper:') ||
            wait.key === `time:${row.waits}` ||
            wait.key === `program:${row.waits}` ||
            wait.key === `agent:${row.waits}` ||
            wait.key === `after:${row.after}`)
      )
      if (ended && n.state !== 'Working' && n.state !== 'Waiting') {
        tracked.waits = [ended]
        notices.push({
          line: `The wait of your row "${oneLine(row.text)}" is over: ${ended.fact}`,
          tracked
        })
      }
    }
    if (
      notices.length &&
      eligible(n) &&
      free(n) &&
      send(n, notices.map(({ line }) => line).join('\n'))
    ) {
      for (const { tracked } of notices) {
        tracked.waits = []
        tracked.sentAt = now
      }
    }
    state.waits = next
    const own = rows.filter((row) => {
      const last = state.named.get(row.id)
      return (
        last &&
        state.asked.has(row.id) &&
        last.again < NAMED &&
        now >= last.at + 2 ** last.again * interval
      )
    })
    if (!own.length || n.state === 'Working' || n.state === 'Waiting') continue
    if (!eligible(n) || !free(n)) continue
    for (const row of own) state.asked.delete(row.id)
    const reason = left(board, n, now, 0)
    // The wait is another one by now, or over: nothing to name.
    if (!reason || !own.some((row) => state.asked.has(row.id))) continue
    state.reason = reason
    if (send(n, reason)) for (const row of own) state.named.get(row.id)!.again++
  }
}
