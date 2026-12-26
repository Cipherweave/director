// The newest result of an agent: the last answer of its last finished turn, kept with the agent
// as the program gives it at the end of the turn. No agent has to send anything for it.
import { open } from 'node:fs/promises'
import { PERSON } from './handover-data'
import { transcriptPath } from './program-events'
import { quoted } from './quoted'
import { backwards } from './records'
import type { Event } from './frame'
import type { Chat } from './shared'

const APP = 'Director app'
const MOST = 40000
const SHORT = 160
const ENOUGH = 40
/** Received answers kept beside the newest one; unread answers stay until received. */
const KEPT = 20
/** One turn may report its end twice. */
const TWICE = 2000
function setAside(n: Chat, result = n.result) {
  if (result) {
    const answers = [...(n.answers ?? []), result]
    const received = (a: NonNullable<Chat['result']>) => !n.parent || a.seen?.includes(n.parent)
    const kept = new Set(answers.filter(received).slice(-KEPT))
    n.answers = answers.filter((a) => !received(a) || kept.has(a))
  }
}
/** What a new session says to take over after a Reload (handover.ts): no result of its work. */
const RECEIVED = /^RECEIVED [\da-f-]{36}$/

/** The words alone: no code, no marks of headings, lists, links or tables. */
function plain(text: string) {
  return text
    .replace(/^(```|~~~)[\s\S]*?(?:^\1.*$|$(?![\s\S]))/gm, '\n')
    .replace(/^\s*\|.*$/gm, '')
    .replace(/^\s*(?:#{1,6}|[-*+>]|\d+[.)])\s+/gm, '')
    .replace(/^\s*(?:[-*_]\s*){3,}$/gm, '')
    .replace(/!?\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/(\*\*|__|`)(.+?)\1/g, '$2')
}
/** A line is at least one sentence: a heading or a point of a list has no full stop. */
const sentences = (text: string) =>
  plain(text)
    .split('\n')
    .flatMap((line) => line.split(/(?<=[.!?…]["”)]?)\s+|(?<=[。！？])/))
    .map((s) => s.trim())
    .filter((s) => /[\p{L}\p{N}]/u.test(s))

/** How an answer begins: sentences until something is said, "Done." alone says nothing. */
export function beginning(text: string, size = SHORT) {
  let said = ''
  for (const s of sentences(text)) {
    if (said.length >= ENOUGH || (said && said.length + s.length > size)) {
      break
    }
    said = said ? `${said} ${s}` : s
  }
  return quoted(said, size)
}
const ASKS = ['?', '？', '؟']
/** A mark inside code asks nothing: it stands aside while the sentences are found. */
const aside = (c: string) => String.fromCharCode(0xe000 + ASKS.indexOf(c))
const back = (c: string) => ASKS[c.charCodeAt(0) - 0xe000]
/** What an answer asks, in its own words and order. */
export const questions = (text: string) =>
  sentences(text.replace(/`[^`\n]+`/g, (code) => code.replace(/[?？؟]/g, aside)))
    .filter((s) => /[?？؟]["”)*_]*$/.test(s))
    .map((s) => s.replace(/[\ue000-\ue002]/g, back))

/**
 * Words of an answer that may say it is blocked, failed or needs someone. They are only looked for
 * to wake sooner, never to wait: one too many costs a wake ("nothing failed"), one too few minutes.
 */
const STEMS =
  'block|fail|stop|halt|refus|reject|den(?:y|ied|ies|ial)|forb[ia]d|brok|break|crash|abort|cancel|interrupt|kill|stuck|stall|hang|hung|error|exception|conflict|expir|warn|careful|danger|risk|problem|trouble|need|require|missing|wrong|decision|decide|choose|approv|permission'
const NOT = "(?: not|n['’]t)"
const WHOLE = [
  'unable|impossible|cannot|can not|no longer|not (?:ok|okay|able|possible|allowed|permitted|working)',
  `(?:ca|could|wo|would)${NOT}|(?:will|does|did|do|is|are|was|were|has|have)${NOT} (?:work|pass|start|open|run|respond|answer|load|connect|build|finish|complete|succeed|arrive|reach)(?:s|ed|ing)?`,
  '(?:is|are|was|were|went|goes) (?:down|full|red|lost)|limit|r[au]n(?:s|ning)? out|time[ds]? ?out|exit(?:ed)?(?: with)?(?: code)? [1-9]\\d*',
  'on hold|g[ia]ven? up|gives? up|please|let me know'
].join('|')
const TROUBLED = new RegExp(
  `(?<![\\p{L}\\p{N}])(?:(?:${STEMS})|(?:${WHOLE})(?![\\p{L}\\p{N}]))`,
  'iu'
)
/** Waiting for someone; a name begins with a capital. "Waiting for the test" is only work. */
const FOR_SOMEONE =
  /(?<!\p{L})[Ww]ait(?:s|ed|ing)? (?:for|on) (?:\p{Lu}|(?:you|your|the (?:owner|user|person|manager))(?!\p{L}))/u
export const troubled = (text: string) => TROUBLED.test(text) || FOR_SOMEONE.test(text)

/**
 * Who it has worked for since its last answer. The person only when nobody else asked: a word of
 * theirs in the middle of a task leaves it the task of the one who gave it.
 */
export function asker(n: Chat) {
  const all = n.messages.filter((m) => !m.tool && !m.note && !m.speed && m.from !== n.name)
  const since = all.filter((m) => (m.at ?? 0) > (n.result?.at ?? 0))
  return (since.find((m) => m.from !== PERSON) ?? since[0] ?? all.at(-1))?.from
}

/** How the turn that ends now came about, for what its parent is woken for (team-note.ts). */
function origin(n: Chat): Pick<NonNullable<Chat['result']>, 'alone' | 'crossed'> {
  const before = n.result
  const since = n.messages.filter(
    (m) => !m.note && !m.speed && (!before || (m.at ?? Infinity) >= before.at)
  )
  const words = since.filter((m) => !m.tool && ![n.name, APP].includes(m.from))
  // The first answer of a helper is about its task; that of a manager is a reply to its order.
  // Who wrote past the app is not known: to a helper it may be its parent, to a manager its helpers do.
  const alone =
    !before?.crossed && words.length <= (before || n.kept ? 0 : 1) && (!!n.kept || !n.addressed)
  const waiting = n.sent?.length || n.queued?.length || n.outgoing || n.unread?.length
  return { ...(alone && { alone }), ...(waiting && { crossed: true }) }
}

/** The last words of the turn that has just ended, however that turn began. */
export function keepAnswer(n: Chat, answer?: string, now = Date.now()) {
  const came = origin(n)
  n.addressed = undefined
  const text =
    answer?.trim() || n.messages.findLast((m) => m.from === n.name && !m.tool)?.text.trim() || ''
  const kept = text.slice(0, MOST)
  if (n.result?.handed && (n.kept || n.task?.state === 'handed in')) {
    const previous = n.answers?.at(-1)
    if (
      n.result.text !== kept &&
      !RECEIVED.test(text) &&
      !(previous?.text === kept && now - previous.at < TWICE)
    ) {
      setAside(n, { text: kept, at: now, by: asker(n) })
    }
    return
  }
  if (RECEIVED.test(text) || (n.result?.text === kept && now - n.result.at < TWICE)) {
    return
  }
  setAside(n)
  n.result = { text: kept, at: now, by: asker(n), ...came }
}
/** Both ways a turn ends: with the program's own last words, or as a plain "done". */
export function turnAnswer(n: Chat, e: Event) {
  if (e.ended || (e.done && !n.interactive)) {
    keepAnswer(n, e.ended?.answer)
  }
}
export function keepHandedIn(n: Chat, text: string, now = Date.now()) {
  const note = text.trim()
  const before = n.result
  // `worker-done` comes by here twice: the second time it says nothing new.
  if (before?.text === note && note.length <= MOST) {
    before.handed = true
    before.finishedAt ??= now
    return
  }
  // An answer the note carries is the hand-in itself. A different one stays beside it: a note can
  // leave out what was only said in the chat.
  if (before?.text && !(!before.handed && note.includes(before.text.trim()))) {
    setAside(n)
  }
  n.result = { text: note.slice(0, MOST), at: now, handed: true, finishedAt: now }
}

/** The words of an answer in one line of a transcript; undefined for any other line. */
export function answerIn(line: string, agent: Chat['agent']): string | undefined {
  let row
  try {
    row = JSON.parse(line)
  } catch {
    return
  }
  if (!row || row.isSidechain || row.isMeta || row.isApiErrorMessage) {
    return
  }
  const p = agent === 'claude' ? row.message : row.payload
  const said =
    agent === 'claude'
      ? row.type === 'assistant'
      : row.type === 'response_item' && p?.type === 'message' && p.role === 'assistant'
  const text =
    said && Array.isArray(p?.content)
      ? p.content
          .map((c: { text?: unknown }) => (typeof c?.text === 'string' ? c.text : ''))
          .filter(Boolean)
          .join('\n')
      : ''
  return text.trim() ? text : undefined
}

/** The whole last answer, for an agent from before the app kept it: from its own transcript. */
export async function lastAnswer(n: Chat, folder: string) {
  if (n.result) {
    return n.result
  }
  const source = n.swapped ? undefined : (n.transcript ?? n.history)
  const path =
    source &&
    (await transcriptPath(n, folder, {
      session_id: source.session,
      transcript_path: source.path
    }).catch(() => undefined))
  if (path) {
    const handle = await open(path, 'r')
    let found: { text: string; at?: number } | undefined
    try {
      await backwards(handle, (await handle.stat()).size, (line) => {
        const text = answerIn(line, n.agent)
        if (text) {
          found = { text, at: Date.parse(JSON.parse(line).timestamp) || undefined }
        }
        return !!found
      })
    } catch {
      // It is being written, or gone: what Chat has is as good.
    } finally {
      await handle.close()
    }
    if (found) {
      return found
    }
  }
  const m = n.messages.findLast((m) => m.from === n.name && !m.tool)
  return m && { text: m.text, at: m.at }
}
