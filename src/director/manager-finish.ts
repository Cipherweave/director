import type { MapCheck } from '../shared/agent-map/types'
import { sameName } from '../shared/agent-map/layers'
import { cutNote, checklistManager } from './checklist-context'
import { atWork, helperOnRow, sections, waiter } from './item-state'
import { untagged } from './quoted'
import type { Board, Chat } from './shared'
import { asksOnly, waitAgent, waitFor, waitsUntil } from './wait-for'

const intro = 'Begun on your checklist and not finished:'
const instructions =
  'A row is finished when it is live, was seen working and is marked done. A row waits only when somebody told you to wait with it, or when something is missing that you cannot get yourself. Then say what: checklist --waits "Name: what" --item "words of the row", or --waits "until 18:30".'
const askedLine =
  'A wait you set yourself counts only as a question, and the row stays unfinished. Being asked to report is no wait: the work goes on after the report. Leave a wait only where you were told to stop until somebody answers, or where something is missing. End every other one and go on: checklist --clear-wait "words of the row".'
const stopLine = 'Stopped with unfinished tasks'
const interval = 10 * 60_000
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
  reason?: string
  signature?: string
  waits: Map<string, Tracked>
  /** Rows whose own wait was named to it since the last message: once, never in a circle. */
  asked: Set<string>
  agents: Map<string, AgentWait>
}
const runs = new WeakMap<Chat, Run>()
const manager = (n: Chat) => !!n.parent && checklistManager(n)
function run(n: Chat) {
  let value = runs.get(n)
  if (!value) {
    value = { sent: 0, waits: new Map(), asked: new Set(), agents: new Map() }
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

const begun = (row: MapCheck) =>
  row.state !== 'done' && (row.state === 'doing' || row.started != null || row.ready || row.failed)
const ownRows = (board: Board, n: Chat) => sections(board, n).flatMap((area) => area.checks)

function blockers(board: Board, n: Chat, row: MapCheck, now: number, programs: number): Wait[] {
  const found: Wait[] = []
  const kind = waitFor(board, row.waits, now)
  const agent = waitAgent(board, n, row.waits, kind)
  const parent = agent && agent.id === n.parent
  if (parent || kind === 'person' || row.question || waiter(board, row)) {
    found.push({ key: 'person', still: () => true })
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
      if (state.reason && prompt?.trim() === state.reason.trim()) return
      state.interrupted = false
      state.reason = undefined
      state.asked.clear()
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
  return n.unfinished && eligible(n) && ownRows(board, n).some(begun) ? stopLine : undefined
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
  const rows = ownRows(board, n)
  const signature = JSON.stringify(
    rows.map((row) => [
      row.id,
      row.revision,
      row.started,
      row.state,
      row.ready,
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
    state.signature = signature
    state.sent = 0
    n.unfinished = undefined
  }
  const programs = n.agent === 'claude' ? Number(fields.background_count) : 0
  const asks = (row: MapCheck) =>
    row.waitsBy === n.id && asksOnly(board, row) && !waiter(board, row) && !state.asked.has(row.id)
  const left = rows.filter(begun).filter((row) => {
    const waits = blockers(board, n, row, now, programs)
    state.waits.set(row.id, { ...state.waits.get(row.id), waits })
    return !waits.length || (asks(row) && waits.every((wait) => wait.key === 'person'))
  })
  if (!left.length) {
    state.sent = 0
    n.unfinished = undefined
    return
  }
  if (state.sent >= 3) {
    n.unfinished = true
    return
  }
  // Leave room for the instructions and at least one complete row ID.
  const cap = n.agent === 'codex' ? 2500 : 10_000
  const size = n.agent === 'codex' ? Buffer.byteLength : (s: string) => s.length
  const lines: string[] = []
  const named: string[] = []
  const own = left.filter(asks)
  const last = own.length ? `${instructions}\n${askedLine}` : instructions
  let used = size(intro) + size(last) + 2
  const perRow = Math.floor((cap - used) / left.length)
  for (const row of left) {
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
  for (const row of own) if (named.includes(row.id)) state.asked.add(row.id)
  state.sent++
  return (state.reason = [intro, ...lines, last].join('\n'))
}

export function wakeManagers(
  board: Board,
  free: (n: Chat) => boolean,
  send: (n: Chat, text: string) => boolean,
  now = Date.now()
) {
  for (const n of board.nodes) {
    if (!manager(n)) continue
    if (!eligible(n) && !n.question && !n.pending) continue
    const state = run(n)
    if (state.interrupted || n.unfinished) continue
    const rows = ownRows(board, n).filter(begun)
    const ids = new Set(rows.map((row) => row.id))
    for (const id of state.agents.keys()) {
      if (!ids.has(id)) state.agents.delete(id)
    }
    const next = new Map<string, Tracked>()
    const notices: { line: string; tracked: Tracked }[] = []
    for (const row of rows) {
      const old = state.waits.get(row.id)
      const waits = blockers(board, n, row, now, 0)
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
          (wait.key.startsWith('helper:') ||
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
  }
}
