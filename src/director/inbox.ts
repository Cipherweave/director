// A message of another agent goes at once into Claude's own inbox, the way its SendMessage takes, and
// Claude decides when it is read. The app keeps a copy until the chat's own transcript shows it as
// read. One that never shows is said to be not confirmed, to both sides: it is never typed as well.
// What a closed program never read goes to the next one. Only what cannot go in there is typed.
import { randomBytes } from 'node:crypto'
import { enqueue, unqueue } from './queue'
import { untagged } from './quoted'
import { audit } from './signals'
import type { Hook } from './program-events'
import type { Place, Row } from './unread'
import type { Chat } from './shared'

/** One message on its way into a chat, until that chat shows it as read. */
export type Sent = {
  /** Stands in the text: Claude drops the same words twice in silence, and by it one is found. */
  id: string
  /** Who sends it, in plain words, and which chat that is. */
  head: string
  sender?: string
  text: string
  from: string
  at: number
  /** Where it was sent: its row stands behind that. */
  in?: Place
}
/** Who sends it, for the one who gets it. With the id once it was on its way before. */
export type By = Pick<Sent, 'head' | 'sender'> & { id?: string }

const LOOK = 700
/** One that a long step keeps unread is looked for less often. */
const LATER = 3000
/** So long after a turn, or at rest, Claude would long have shown what it has. */
const QUIET = 30000
/** What the owner of the program says when it began to write and does not know the end (inbox.go). */
const UNSURE = 'no answer in time'

export function headOf(from: Chat, to: Chat) {
  const name = `“${untagged(from.name)}”`
  if (to.parent !== from.id) {
    return from.parent ? `From ${name}, above you` : 'From the Director, above your manager'
  }
  return from.parent
    ? `From ${name}, ${from.kept ? 'the manager you report to' : 'who started you'}`
    : 'From the Director you report to'
}
export const newMark = () => randomBytes(4).toString('hex')
const marked = (text: string, s: { id: string }) => text.includes(`(message ${s.id})`)
export const wordsOf = (s: Pick<Sent, 'head' | 'text'> & { id?: string }) =>
  `${s.head} (message ${s.id}):\n${s.text}`

const attribute = (text: string) =>
  text
    .replace(/[\r\n]+/g, ' ')
    .replace(/&/g, '&amp;')
    .replace(/"/g, '&quot;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
/** With the sender's name, which Claude shows its person. No text can close the tag itself. */
export const inTag = (name: string, text: string) =>
  `<cross-session-message from-name="${attribute(name)}">\n${text.replace(/<(?=\/?cross-session-message)/gi, '‹')}\n</cross-session-message>`
const inside = (s: Sent) => inTag(s.from, wordsOf(s))

const note = (from: string, what: string) => `Message from ${from} ${what}`
/** Keeps the copy, and says in the chat that it was sent. */
export function keep(n: Chat, text: string, from: string, by: By, at = Date.now()): Sent {
  const sent = { ...by, id: by.id ?? newMark(), text, from, at }
  n.sent = [...(n.sent ?? []), sent]
  const line = { text: note(from, 'sent'), from: 'Director app', note: true }
  n.messages.push({ text, from, at, pass: sent.id }, { ...line, at, pass: sent.id })
  return sent
}
function drop(n: Chat, id: string) {
  const left = n.sent?.filter((s) => s.id !== id)
  n.sent = left?.length ? left : undefined
}
function over(n: Chat, s: Sent, as: 'read' | 'taken back' | 'not confirmed') {
  drop(n, s.id)
  for (const m of n.messages) {
    if (m.pass === s.id && m.note) {
      m.text = note(s.from, as)
    }
  }
}

const said = new Set<string>()
/** Claude has it, a turn ended after it was sent, and for how long it should have shown since. */
type Post = { taken?: boolean; ended?: boolean; quiet: number }
export function inbox(
  node: Chat,
  chat: {
    /** Its transcript as it is now. */
    place: () => Promise<Place | undefined>
    rows: (from: Place, wanted: (line: string) => boolean) => Promise<Row[]>
    write: (frame: object) => void
    /** Its screen says that it runs with every permission given. */
    bypass: () => boolean
  },
  /** The program was opened with words of its own: they come first. */
  first: boolean,
  changed: (unsure?: { text: string; by: By }[]) => void
) {
  const born = Date.now()
  /** Whether it takes messages; until the chat's first prompt nobody knows, and they are typed. */
  let there: boolean | undefined
  /** Why it takes none any more. */
  let trouble = ''
  let begun = !first
  let closed = false
  /** What an earlier program was sent, and whether that one had it cannot be read just now. */
  let blind = false
  let last = born
  let busy = Promise.resolve()
  let timer: ReturnType<typeof setTimeout> | undefined
  const posts = new Map<string, Post>()
  const fresh = () => (node.sent ?? []).filter((s) => !posts.has(s.id))
  const resting = () => !!node.ready && !node.outgoing && ['Idle', 'Done'].includes(node.state)
  /** With every permission given Claude would ask its person about each message first. */
  const shut = () => !!trouble || !!node.bypass || !!node.mapUnavailable || chat.bypass()

  /** Reads the transcripts from where these messages went in. False: one cannot be read. */
  async function look(list: Sent[]) {
    const now = node.transcript && { ...node.transcript, bytes: 0 }
    const from = new Map<string, Place>()
    for (const p of list.flatMap((s) => s.in ?? now ?? [])) {
      if (p.bytes < (from.get(p.session)?.bytes ?? Infinity)) {
        from.set(p.session, p)
      }
    }
    // Another conversation since (a reload, /clear): that one is read from its beginning.
    if (now && from.size && !from.has(now.session)) {
      from.set(now.session, now)
    }
    let whole = true
    for (const p of from.values()) {
      const rows = await chat
        .rows(p, (line) => list.some((s) => line.includes(s.id)))
        .catch(() => void (whole = false))
      for (const row of rows ?? []) {
        list.filter((s) => marked(row.text, s)).forEach((s) => shows(s, row.as))
      }
    }
    return whole
  }
  function shows(s: Sent, as: Row['as']) {
    const post = posts.get(s.id)
    if (as === 'queued' && post) {
      post.taken = true
    } else if (['read', 'late', 'back'].includes(as) && node.sent?.includes(s)) {
      // Taken back, it stands in the person's own box: theirs to send, never sent again.
      over(node, s, as === 'back' ? 'taken back' : 'read')
      changed()
    }
  }
  function unsure(list: Sent[]) {
    if (list.length) {
      list.forEach((s) => over(node, s, 'not confirmed'))
      audit(`${list.length} message sent to Claude, not confirmed by its transcript`)
      changed(list.map((s) => ({ text: s.text, by: s })))
    }
  }
  /** Certain not to be in: typed at once, like the person's own words. */
  function typed(list: Sent[]) {
    for (const s of list) {
      const { text, from, head, sender, id } = s
      enqueue(node, text, from, [], { head, sender, id }, Infinity)
      drop(node, id)
      node.messages = node.messages.filter((m) => m.pass !== id)
    }
    changed()
  }
  /** It takes none any more, as long as this program runs. The log says so once. */
  function shutFor(why: string) {
    trouble = why
    if (!said.has(why)) {
      said.add(why)
      audit(`Claude’s inbox did not take a message (${why}). Such messages are typed instead`)
    }
  }

  async function send() {
    if (!begun || node.reloading || (there === undefined && !shut())) {
      return
    }
    // What an agent left in the queue before there was a program goes the same way.
    if (there && !shut()) {
      for (const q of node.queued?.filter((x) => x.by) ?? []) {
        unqueue(node, q.at)
        keep(node, q.text, q.from, q.by!, q.at)
      }
    }
    // A chat opened again: what its transcript shows as read never goes a second time.
    const old = fresh().filter((s) => s.at < born)
    blind = !!old.length && !(await look(old))
    if (blind && Date.now() - born > QUIET) {
      unsure(old.filter((s) => node.sent?.includes(s)))
      blind = false
    }
    const at = fresh().length && !shut() ? await chat.place().catch(() => undefined) : undefined
    const next = fresh().filter((s) => !blind || !old.includes(s))
    if (closed || node.reloading || !next.length) {
      return
    }
    if (there && !shut() && !at) {
      shutFor('its transcript cannot be read')
    }
    if (!there || shut()) {
      return typed(next)
    }
    for (const s of next) {
      posts.set(s.id, { quiet: 0 })
      s.in = at
      chat.write({ message: { id: s.id, text: inside(s) } })
    }
  }
  /** One rule for all that Claude does not show: a turn ended without it, or it rests. */
  async function check() {
    const list = (node.sent ?? []).filter((s) => posts.has(s.id))
    await look(list)
    const step = Math.min(Date.now() - last, LATER)
    last = Date.now()
    const late = list.filter((s) => {
      const post = posts.get(s.id)!
      post.quiet = resting() || (post.ended && !post.taken) ? post.quiet + step : 0
      return node.sent?.includes(s) && post.quiet > QUIET
    })
    if (late.length) {
      // For good: a row that comes later still says nothing of those typed since.
      shutFor('it never showed one')
    }
    unsure(late)
  }
  /** One after the other: two at once would send the same message twice. */
  function run() {
    busy = busy
      .then(async () => {
        if (!closed) {
          await send()
          await check()
        }
      })
      .catch(() => undefined)
      .then(() => {
        clearTimeout(timer)
        const open = (node.sent ?? []).some((s) => posts.has(s.id))
        if (!closed && (open || blind)) {
          const soon = open && node.sent!.some((s) => Date.now() - s.at < 60000)
          timer = setTimeout(run, soon && !blind ? LOOK : LATER)
          timer.unref?.()
        }
      })
  }
  function flush() {
    // The words it was opened with did not go in, or were a command, which has no prompt.
    begun ||= !!node.outgoing?.failed || resting()
    if (begun && !closed && !node.reloading && (fresh().length || node.queued?.some((q) => q.by))) {
      run()
    }
  }
  return {
    /** Whether a message can go this way. While Claude is still opening it is kept for it. */
    takes: () => there !== false && !shut() && !closed,
    /** Called with everything that happens: sends what has not gone to this program yet. */
    flush,
    /** Every hook of the chat itself. True when it announces one of these messages, not typed words. */
    hook(f: Hook) {
      const given = f.inbox
      delete f.inbox
      const prompt = f.hook_event_name === 'UserPromptSubmit' && !f.agent_id
      begun ||= prompt
      if (given) {
        there = true
        // Without an address Claude would ask, also about what lies there when it changes to that:
        // such a chat gets its messages typed for good.
        node.bypass ||= !given.socket || undefined
        chat.write({ inbox: given })
      } else if (prompt || f.hook_event_name === 'SessionStart') {
        there = !prompt && !!there
      }
      if (f.hook_event_name.startsWith('Stop') && !f.agent_id) {
        posts.forEach((p) => (p.ended = true))
      }
      flush()
      // Of a very long prompt only the id of the message comes with the hook.
      const mine = (node.sent ?? []).filter(
        (s) => prompt && posts.has(s.id) && (f.prompt_message === s.id || marked(f.prompt ?? '', s))
      )
      mine.forEach((s) => (posts.get(s.id)!.taken = true))
      return mine.length > 0
    },
    /** What the program took and has not read: a chat begun anew (/clear) reads it there. */
    open: () => (node.sent ?? []).filter((s) => posts.get(s.id)?.taken).map(inside),
    /** What the owner of the program says of a message it wrote. True when the line was that. */
    line(text: string) {
      if (!text.startsWith('{"posted":')) {
        return false
      }
      let word: { id?: string; ok?: boolean; error?: string } = {}
      try {
        word = JSON.parse(text).posted ?? {}
      } catch {
        return true
      }
      const sent = node.sent?.find((s) => s.id === word.id)
      if (sent && posts.has(sent.id) && !word.ok && word.error !== UNSURE) {
        shutFor(String(word.error ?? 'refused').slice(0, 80))
        typed([sent])
      }
      return true
    },
    stop() {
      closed = true
      clearTimeout(timer)
    }
  }
}
