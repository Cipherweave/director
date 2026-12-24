// Words that were on their way as the last program ended: typed, or in Claude's own queue. The saved
// chat says what became of them, behind the place where they went in: read, or never read and then
// they go again. Where that is not clear the person is told, and nothing goes twice on a guess.
import { add, tell, type Chat } from './shared'
import { isTyped, wordsIn, type Place, type Row } from './unread'
import { unqueue } from './queue'
import { waitAgain } from './hand-in'
import { quoted } from './quoted'
import { typable } from './terminal-dialog'
import { CONTINUE, resting, told } from './resume'

type Waiting = NonNullable<Chat['queued']>[number]

/** It may have gone in, and nobody can know: said, and never typed again. */
function doubt(n: Chat, q: Waiting) {
  into(n, q)
  tell(
    n,
    q.from === 'You'
      ? 'This message may not have arrived. Send it again if it does not answer.'
      : `A message from ${quoted(q.from)} may not have arrived, and is not sent again.`
  )
}
/** Out of those that wait; one that Claude took stands in the chat already. */
function into(n: Chat, q: Waiting) {
  if (unqueue(n, q.at)) {
    add(n, q.text, q.from)
    Object.assign(n.messages.at(-1)!, { at: q.at, ...(q.files && { files: q.files }) })
  }
}

/** No hook comes from this chat, so nothing tells which one it is. Of Codex nothing is looked up. */
export function doubtful(n: Chat) {
  const never = n.mapUnavailable || n.agent === 'codex'
  const list = never ? (n.queued ?? []).filter((q) => q.tried) : []
  list.forEach((q) => doubt(n, q))
  return list
}

/**
 * As the next program opens the same chat. `here`: the end of its last finished turn. `born`: what is
 * newer was never on its way before. Gives back those that nobody knows of.
 */
export async function settleTyped(
  n: Chat,
  read: (from: Place) => Promise<Row[]>,
  here: Place | undefined,
  born: number
) {
  const taken = n.unread ?? []
  // The app's own go is told again after each end.
  const typed = (n.queued ?? []).filter(
    (q) => q.from !== 'Director app' && (q.tried || q.at < born)
  )
  const list = [
    ...taken.map((q) => ({ q, went: true, words: wordsIn(q.prompt) })),
    ...typed.map((q) => ({ q, went: !!q.tried, words: wordsIn(typable(q.tried ?? q.text)) }))
  ]
  /** True: read. False: never. Neither: nobody can say. */
  async function wasRead({ q, went, words }: (typeof list)[number]) {
    // A command may leave no row, and pictures have no words.
    if (went && (!words || words.startsWith('/'))) {
      return
    }
    const id = q.by?.id
    const shows = ({ as, text }: Row) =>
      ['read', 'late', 'back'].includes(as) &&
      (id
        ? text.includes(`(message ${id})`)
        : isTyped(text, { ...q, words }) || (as === 'back' && wordsIn(text).includes(words)))
    const own = !!q.in && (await read(q.in)).some(shows)
    // It may stand in another conversation begun since (/clear).
    const other = here && here.session !== q.in?.session && { ...here, ...(q.in && { bytes: 0 }) }
    if (own || (other && (await read(other)).some(shows))) {
      // The same words of another message would look just like it.
      return id || (own && !list.some((x) => x.q !== q && x.words === words)) ? true : undefined
    }
    return q.in || here ? false : undefined
  }
  const again: Waiting[] = []
  const unsure: Waiting[] = []
  for (const x of list) {
    const { q } = x
    const there = await wasRead(x).catch(() => undefined)
    const waits = n.queued?.includes(q)
    if (!waits && !taken.includes(q as never)) {
      continue
    }
    if (there === undefined) {
      doubt(n, q)
      unsure.push(q)
    } else if (there && waits) {
      into(n, q)
      // Nobody knows whether it was answered before the end.
      if (resting.has(n)) {
        n.cut = true
      } else if (!told(n)) {
        n.queued = [{ text: CONTINUE, from: 'Director app', at: Date.now() }, ...(n.queued ?? [])]
      }
    } else if (!there && !waits) {
      again.push(q)
    }
    q.tried = q.in = undefined
  }
  n.unread = undefined
  if (again.length) {
    waitAgain(n, again)
  }
  return unsure
}
