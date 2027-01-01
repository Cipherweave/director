// Pure rules for what a map row says and where it sits. Shared by the app, the drawing and tests.
import type { AgentNode, ItemMark, MapCheck } from './types'
import { familyModel } from './newest-model'

export const sameName = (a = '', b = '') => a.trim().toLowerCase() === b.trim().toLowerCase()

type Area = { id?: string; name: string; manager?: string }

/** A manager whose name equals a checklist section's name is that section's manager (any case). */
export function attachManager<A extends Area>(
  areas: A[],
  nodes: { id: string; archived?: boolean }[],
  node: { id: string; name: string }
): A | undefined {
  const alive = (id?: string) => !!id && nodes.some((n) => n.id === id && !n.archived)
  const area = areas.find(
    (a) => sameName(a.name, node.name) && (!a.manager || a.manager === node.id || !alive(a.manager))
  )
  if (area) {
    area.manager = node.id
  }
  return area
}

/** Layer of a node: 0 Director, 1 manager, 2 worker, deeper for a worker's own helpers. */
export function layer(nodes: Pick<AgentNode, 'id' | 'parent'>[], id: string) {
  let n = 0
  for (let cur = nodes.find((x) => x.id === id); cur?.parent; n++) {
    cur = nodes.find((x) => x.id === cur!.parent)
  }
  return n
}

/**
 * The model a helper really runs: the one it names, a family name ("opus") as the program's
 * current model of that family, and nothing or "inherit" as the model of whoever started it.
 */
export function resolveModel(named = '', inherited = '') {
  const id = named.trim()
  if (!id || /^inherit$/i.test(id)) {
    return inherited
  }
  return familyModel(id) ?? id
}

/** A model id as people say it: "Opus 5.5", "Sonnet 5.5", "GPT 6.2 Sol". Unknown: nothing. */
export function shortModel(id = '') {
  const name = resolveModel(id)
  if (!name || name.startsWith('<') || /^default$/i.test(name)) {
    return ''
  }
  const title = (s: string) =>
    s.replace(/(^|[\s-])([a-z])/g, (_, a: string, b: string) => a + b.toUpperCase())
  return name
    .replace(/^claude-/i, '')
    .replace(/\[1m\]$/i, '')
    .replace(/-(\d{8})$/, '')
    .replace(
      /^(haiku|sonnet|opus|fable)-(\d+)-(\d+)$/i,
      (_, f: string, a: string, b: string) => `${title(f)} ${a}.${b}`
    )
    .replace(
      /^gpt-(\d+(?:\.\d+)?)-([a-z].*)$/i,
      (_, v: string, rest: string) => `GPT ${v} ${title(rest.replaceAll('-', ' '))}`
    )
    .replace(/^gpt-/i, 'GPT ')
    .replace(/^(GPT \d+)-(\d+)/, '$1.$2')
    .replace(/^./, (c) => c.toUpperCase())
}

/** A length of time the way the programs write it: "45s", "12m 5s", "2h 53m", "1d 4h". */
export function duration(ms: number) {
  const s = Math.max(0, Math.floor(ms / 1000))
  const [d, h, m] = [Math.floor(s / 86400), Math.floor(s / 3600) % 24, Math.floor(s / 60) % 60]
  return d ? `${d}d ${h}h` : h ? `${h}h ${m}m` : m ? `${m}m ${s % 60}s` : `${s}s`
}

export const STOPPED = 'Stopped before finishing'
/** It ended, or could not go on, with its work unfinished: in words, with the reason if known. */
export function stoppedEarly(n: {
  state: string
  line?: string
  cut?: boolean | 'question'
  held?: unknown
  trouble?: string
}) {
  if (n.trouble && !['Working', 'Starting'].includes(n.state)) {
    return `${STOPPED}. ${n.trouble}`
  }
  return n.state === 'Paused' && n.cut && !n.held && n.line === STOPPED ? STOPPED : undefined
}

export type RowMark = 'working' | 'idle' | 'paused' | 'done' | 'asks' | 'failed'

/**
 * The one mark in front of a row. A message on its way in is work already; a check means the
 * work is finished, never only that the agent is idle.
 */
export function rowMark(
  n: Pick<AgentNode, 'state'> & {
    reloading?: unknown
    closing?: boolean
    stopped?: string
    outgoing?: { failed?: boolean }
  }
): RowMark {
  if (n.reloading || n.closing || n.state === 'Working') {
    return 'working'
  }
  if (n.state === 'Waiting for you' || n.outgoing?.failed) {
    return n.state === 'Paused' ? 'paused' : 'asks'
  }
  if (n.stopped || n.state === 'Failed' || n.state === 'Connection lost') {
    return 'failed'
  }
  if (n.state === 'Paused' || n.state === 'Done') {
    return n.state === 'Paused' ? 'paused' : 'done'
  }
  return n.outgoing ? 'working' : 'idle'
}

/**
 * The words for an agent that only rests while its heavy step goes on: the same everywhere.
 * Trouble (a usage limit) is said first.
 */
export function stepWords(
  n: Parameters<typeof rowMark>[0] & Pick<AgentNode, 'step'> & { trouble?: string }
) {
  if (!n.step || n.trouble || n.state !== 'Idle' || rowMark(n) !== 'idle') {
    return
  }
  const { name, waiting } = n.step
  return waiting
    ? {
        state: 'Queued',
        line: n.step.wait ? `${name}: ${n.step.wait}` : `Waits for free memory: ${name}`,
        mark: 'idle' as const
      }
    : { state: 'Test running', line: `Test running: ${name}`, mark: 'working' as const }
}
export const RESUME_CHAT = 'Resume chat?'

type Shown = Parameters<typeof stepWords>[0] & Pick<AgentNode, 'waits' | 'reloadAgain'>
/** Its turn is open, a message is on its way in, or its step runs on without it. */
export const atWorkNow = (n: Parameters<typeof stepWords>[0]) =>
  (stepWords(n)?.mark ?? rowMark(n)) === 'working'

/**
 * The mark as it is drawn. Whoever works looks like work, whatever it waits for beside it: an empty
 * ring reads as an agent that is gone. With a message on its way in, one that waits has no turn yet.
 */
export const shownMark = (n: Shown): RowMark =>
  n.waits && !n.reloadAgain && !atWorkNow({ ...n, outgoing: undefined })
    ? 'idle'
    : (stepWords(n)?.mark ?? rowMark(n))

/** What it waits for, on its row: only while it rests. At work the row says for how long. */
export const waitWords = (n: Shown) => (shownMark(n) === 'working' ? undefined : n.waits)

/** What an item's mark means, in words: for the note that opens on it and for screen readers. */
export function itemWords(
  mark: ItemMark,
  item: Pick<
    MapCheck,
    'state' | 'failed' | 'progress' | 'release' | 'question' | 'waits' | 'builtIn' | 'installedIn'
  > & {
    stopped?: string
    checker?: string
    waitsIn?: string
    /** The wait is only its agent's own question (wait-for.ts). */
    asksOnly?: boolean
  }
) {
  if (mark === 'failed') {
    return item.failed ? `Failed. ${item.failed}` : 'Failed'
  }
  if (mark === 'started') {
    const why =
      item.stopped ?? (item.waits && `${item.asksOnly ? 'Asks' : 'Waiting'}: ${item.waits}`)
    return `Started${why ? `. ${why}` : ', nobody on it now'}`
  }
  if (mark !== 'open') {
    return {
      doing: item.waits
        ? `${item.asksOnly ? 'Asks' : 'Waiting'}: ${item.waits}`
        : 'Being worked on',
      confirm: `${item.installedIn ? `Version ${item.installedIn} is live` : 'Installed'}, ${item.checker ?? 'its manager'} looks at it next`,
      asks: askWords(item),
      ready: `Built${item.builtIn ? ` in ${item.builtIn}` : ''}, last check missing`,
      update:
        item.release && item.release !== 'next'
          ? `Waits for version ${item.release}`
          : 'Waits for the next version',
      done: 'Done'
    }[mark]
  }
  return 'Not started'
}

/** What the person is waited for: the question itself, or where it is asked. */
export const askWords = (item: {
  question?: string
  waitsIn?: string
  waits?: string
  asksOnly?: boolean
}) =>
  item.question
    ? `Waits for you: “${item.question}”`
    : item.waits
      ? `${item.asksOnly ? 'Asks you' : 'Waits for you'}: ${item.waits}`
      : `Waits for you${item.waitsIn ? ` in ${item.waitsIn}` : ''}`

/** A section's items in plain words: "2 ready, 3 working, 8 open". Zeros and done ones are left out. */
export function itemCounts(marks: ItemMark[]) {
  return (
    [
      ['asks', 'for you'],
      ['ready', 'last check'],
      ['confirm', 'to confirm'],
      ['update', 'waiting for a version'],
      ['doing', 'working'],
      ['failed', 'failed'],
      ['started', 'nobody on it'],
      ['open', 'not started']
    ] as const
  )
    .map(([mark, word]) => [marks.filter((m) => m === mark).length, word] as const)
    .filter(([n]) => n > 0)
    .map(([n, word]) => `${n} ${word}`)
    .join(', ')
}

type Timed = Pick<AgentNode, 'worked' | 'workedBefore' | 'workingSince' | 'start' | 'end'>
/**
 * The row's timer in milliseconds: working time in the present chat only, never the time since it
 * started. A pause or a restart of the app goes on counting; a new chat (a reload) starts at zero.
 */
export const rowTime = (node: Timed, now: number) =>
  Math.max(0, totalTime(node, now) - (node.workedBefore ?? 0))

/** Working time in all chats the agent has had. */
export function totalTime(node: Timed, now: number) {
  if (node.worked == null && node.workingSince == null) {
    // The drawing's sample rows carry a start and an end only.
    return Math.max(0, (node.end ?? now) - node.start)
  }
  return (node.worked ?? 0) + (node.workingSince == null ? 0 : Math.max(0, now - node.workingSince))
}

/** The time in words, for the hint: with the total once there was a chat before this one. */
export function timeWords(node: Timed, now: number) {
  const total = totalTime(node, now)
  if (total < 1000) {
    return ''
  }
  const here = `worked ${duration(rowTime(node, now))}`
  return node.workedBefore ? `${here} in this chat, ${duration(total)} in all its chats` : here
}

/** First row = logo, name, model (muted, only when known, never "Default"), time. */
export function rowFacts(node: Pick<AgentNode, 'name' | 'model' | 'agent'>) {
  const model = (node.model ?? '').trim()
  return {
    name: node.name,
    model: model && !/^default$/i.test(model) ? model : '',
    tip: model && !/^default$/i.test(model) ? `${node.name} · ${model}` : node.name
  }
}
