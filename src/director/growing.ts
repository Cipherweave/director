import type { Chat } from './shared'
import type { Event } from './frame'
import type { Hook } from './program-events'

type Message = Chat['messages'][number]

const FENCE = /^[\s>]*(?:(?:[-*+]|\d+[.)])\s+)*(`{3,}|~{3,})(.*)$/
const ROW = /^[\s>]*\|/

/**
 * What can be shown of an answer that is still being written. It comes in whole lines, but the
 * first line of a code block is only an empty frame: it waits for a line of its own. A table waits
 * until it is complete: each new row may widen a column and would move the rows already read.
 */
export function showable(text: string) {
  const lines = text.split('\n')
  if (lines.at(-1) === '') {
    lines.pop()
  }
  let fence = ''
  let opened = 0
  lines.forEach((line, i) => {
    const mark = line.match(FENCE)
    if (!fence && mark && !(mark[1][0] === '`' && mark[2].includes('`'))) {
      fence = mark[1]
      opened = i
    } else if (fence && mark && mark[1].startsWith(fence) && !mark[2].trim()) {
      fence = ''
    }
  })
  let end = lines.length
  if (fence) {
    if (!lines.slice(opened + 1).some((l) => l.trim())) {
      end = opened
    }
  } else {
    while (end > 0 && ROW.test(lines[end - 1])) {
      end--
    }
  }
  return end === lines.length
    ? text
    : lines
        .slice(0, end)
        .map((l) => `${l}\n`)
        .join('')
}

type Draft = {
  batches: Map<number, Hook>
  next: number
  text: string
  shown: string
  over: boolean
}

/** Puts the batches of each message together, in their order, whatever order they arrive in. */
export function drafts(receive: (e: Event) => void = () => {}) {
  const open = new Map<string, Draft>()
  return (f: Hook): Event | undefined => {
    const id = f.message_id
    if (!id || f.agent_id || typeof f.index !== 'number' || typeof f.delta !== 'string') {
      return
    }
    let d = open.get(id)
    if (!d) {
      d = { batches: new Map(), next: 0, text: '', shown: '', over: false }
      open.set(id, d)
      if (open.size > 16) {
        open.delete(open.keys().next().value!)
      }
    }
    if (d.over || f.index < d.next) {
      return
    }
    d.batches.set(f.index, f)
    let final = false
    for (let b = d.batches.get(d.next); b && !d.over; b = d.batches.get(d.next)) {
      d.batches.delete(d.next++)
      d.text += b.delta
      final = !!b.final && !b.cut
      // After a cut the rest would not fit on: the whole text comes with the transcript.
      d.over = final || !!b.cut
    }
    const text = final ? d.text : showable(d.text)
    if (!text.trim() || (text === d.shown && !final)) {
      return
    }
    d.shown = text
    const event = { delta: text, grow: { id, final } }
    receive(event)
    return event
  }
}

const bare = (text: string) => text.replace(/\s+/g, '')
/** The messages of this agent since the person last wrote. */
function turn(n: Chat) {
  return n.messages.slice(n.messages.findLastIndex((m) => m.from === 'You') + 1)
}

/** The answer so far: its message is made once, where it belongs, and then grows in its place. */
export function grow(n: Chat, text: string, { id, final }: NonNullable<Event['grow']>) {
  const own = n.messages.findLast((m) => m.grow?.id === id)
  if (own?.grow?.whole) {
    return false
  }
  if (own) {
    own.text = text
    own.partial = !final
    own.grow!.final = final || undefined
    return true
  }
  const start = bare(text)
  if (
    turn(n).some((m) => !m.tool && !m.grow && m.from === n.name && bare(m.text).startsWith(start))
  ) {
    // The whole text was faster than these lines.
    return false
  }
  n.messages.push({
    at: Date.now(),
    from: n.name,
    text,
    partial: !final,
    grow: { id, final: final || undefined }
  })
  return true
}

/** The exact text takes the place of what grew of it. False when nothing of it was shown. */
export function settleGrown(n: Chat, say: string, beforeTool?: string) {
  const whole = bare(say)
  // One that was stopped in an earlier turn keeps what it showed.
  const asked = n.messages.findLastIndex((m) => m.from === 'You')
  const open = n.messages.filter((m, i) => m.grow && !m.grow.whole && (m.partial || i > asked))
  const starts = (m: Message) => whole.startsWith(bare(m.text))
  const found =
    open.find((m) => bare(m.text) === whole) ??
    open.filter(starts).sort((a, b) => b.text.length - a.text.length)[0] ??
    open.find((m) => bare(m.text).startsWith(whole)) ??
    // The end of a turn can be told late, with the next question already taken: its answer stands.
    n.messages
      .slice(n.messages.slice(0, Math.max(asked, 0)).findLastIndex((m) => m.from === 'You') + 1)
      .find((m) => m.grow?.final && !m.grow.whole && bare(m.text) === whole)
  if (!found) {
    return false
  }
  // A first try that the program gave up and began again: its words are in this text.
  const index = n.messages.indexOf(found)
  n.messages = n.messages.filter(
    (m, i) => m === found || i > index || !open.includes(m) || !starts(m)
  )
  found.text = say
  found.partial = false
  found.grow!.whole = true
  const [at, tool] = [
    n.messages.indexOf(found),
    beforeTool ? n.messages.findLastIndex((m) => m.toolId === beforeTool) : -1
  ]
  if (tool >= 0 && tool < at) {
    n.messages.splice(at, 1)
    n.messages.splice(tool, 0, found)
  }
  return true
}

/** Nothing more comes (stopped, closed): what grew stays as it was shown. */
export function endGrown(n: Chat) {
  for (const m of n.messages) {
    if (m.grow && m.partial) {
      m.partial = false
    }
  }
}
