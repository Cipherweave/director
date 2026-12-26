// A prompt just went in. Was it typed by the person? The hook does not say; the transcript does,
// in the row the program writes right after the hook. What this app typed itself is known at once.
import { open } from 'node:fs/promises'
import { transcriptPath, type Hook } from './program-events'
import { programText, rowText, writer } from './writer'
import type { Event } from './provider'
import type { Chat } from './shared'
import { squeeze } from './readback'
import { isTyped, lengthOf } from './unread'

const BEFORE = 64 * 1024
const MOST = 32 * 1024 * 1024
/** A hook leaves out the words of a very long prompt, never of a shorter one (hook_text.go). */
const LONG = 8000

/** The newest user row with these words in this end of a transcript, as who wrote it. */
export function writerOf(tail: string, prompt: string, since: number) {
  const want = squeeze(prompt)
  const lines = tail.split('\n')
  for (let i = lines.length - 1; i >= 0; i--) {
    if (!/"type"\s*:\s*"(?:user|attachment)"/.test(lines[i])) {
      continue
    }
    let row
    try {
      row = JSON.parse(lines[i])
    } catch {
      // Cut off at the front, or still being written at the end.
      continue
    }
    const at = Date.parse(row?.timestamp)
    const user = row?.type === 'user' || row?.attachment?.type === 'queued_command'
    // The same words asked before do not answer for this one.
    if (!user || row.isSidechain || at < since || !squeeze(rowText(row)).includes(want)) {
      continue
    }
    return writer(row)
  }
}

/** What the app typed for this agent, and nothing else. */
function ours({ outgoing: o }: Chat, { prompt, prompt_omitted: long }: Hook) {
  if (o && prompt === undefined) {
    return !long || (o.words ?? o.text).length > LONG
  }
  return !!o && isTyped(prompt!, o)
}

export function promptOrigin(
  node: Chat,
  folder: string,
  receive: (e: Event) => void,
  closed: () => boolean
) {
  type Ask = { f: Hook; prompt: string; from: number; since: number; tries: number }
  let ask: Ask | undefined
  let timer: ReturnType<typeof setTimeout> | undefined
  function tell(found: Ask, who: 'person' | 'other') {
    if (ask !== found) {
      return
    }
    ask = undefined
    clearTimeout(timer)
    if (!closed()) {
      receive(who === 'person' ? { user: found.prompt, own: true } : { woken: true })
    }
  }
  async function look(a: Ask) {
    const path = await transcriptPath(node, folder, a.f)
    const handle = path && (await open(path, 'r'))
    if (!handle) {
      return
    }
    try {
      const { size } = await handle.stat()
      const from = Math.max(0, a.from - BEFORE, size - MOST)
      const { buffer } = await handle.read(Buffer.alloc(size - from), 0, size - from, from)
      return writerOf(buffer.toString('utf8'), a.prompt, a.since)
    } finally {
      await handle.close()
    }
  }
  const size = async (f: Hook) => {
    const path = await transcriptPath(node, folder, f).catch(() => undefined)
    return path ? await lengthOf(path).catch(() => 0) : 0
  }
  /** Decides now, with what the transcript says so far; without a word from it, by the words. */
  async function settle() {
    const a = ask
    if (a) {
      const who = await look(a).catch(() => undefined)
      tell(a, who ?? (programText(a.prompt) ? 'other' : 'person'))
    }
  }
  function again(a: Ask) {
    // Soon at first: what he types in Terminal is in Chat at once. After two seconds it is decided.
    timer = setTimeout(
      () => {
        void look(a)
          .catch(() => undefined)
          .then((who) => (who ? tell(a, who) : ask === a && (++a.tries < 20 ? again(a) : settle())))
      },
      a.tries < 5 ? 30 : 120
    )
  }
  return {
    /** `entered`: ours may stand in the box. `another`: the prompt is another agent's message. */
    async heard(f: Hook, entered = () => true, another = false) {
      await settle()
      const { prompt } = f
      const mine = node.agent !== 'claude' || (entered() && ours(node, f))
      const o = mine ? node.outgoing : undefined
      // Claude's own queue showed them before this hook came: they stand in Chat already.
      if (!another && !mine && /<cross-session-message\s/.test(prompt ?? '')) {
        node.addressed = true
      }
      const late = node.unread?.find((u) => u.early && isTyped(prompt ?? '', u))
      if (another || (late && !mine)) {
        Object.assign(late ?? {}, { early: undefined })
        receive({ woken: true })
      } else if (!mine && prompt?.trim()) {
        ask = { f, prompt, from: await size(f), since: Date.now() - 5000, tries: 0 }
        again(ask)
      } else {
        const omitted = f.prompt_omitted && 'Prompt text omitted because it was too long.'
        const user = prompt ?? o?.words ?? o?.text ?? (omitted || '')
        if (user || o?.files?.length) {
          receive({ user, own: !mine || undefined })
        }
      }
    },
    settle,
    /** What it does or says next comes after the words that began it: they are decided first. */
    async before(f: Hook) {
      if (/^(?:Stop|PreToolUse|PostToolUse|MessageDisplay)/.test(f.hook_event_name)) {
        await settle()
      }
    },
    forget() {
      ask = undefined
      clearTimeout(timer)
    }
  }
}
