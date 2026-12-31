// The program's own input box, read from its screen. An empty box and a still screen mean the
// program waits for the next message, whatever the hooks did or did not say.
import { claudeBox } from './claude-box'
import { codexBox } from './codex-box'
import type { Program } from './shared'
import { oldChatChoice, terminalDialog } from './terminal-dialog'
import type { usageScreen } from './usage-screen'

/** What stands in the input box; undefined when the screen shows no input box at all. */
export const boxText = (screen: string, agent: Program) => inputBox(screen, agent)?.text

/** The input box and the rows under it, where Claude may open a question of its own. */
function inputBox(screen: string, agent: Program) {
  if (agent === 'claude') {
    const box = claudeBox(screen)
    return box && { text: box.text.trim(), below: box.below }
  }
  const rows = screen.replaceAll('\u00a0', ' ').split('\n')
  const box = codexBox(rows)
  if (!box) {
    return
  }
  const { start, end } = box
  const text = rows
    .slice(start, end)
    .map((row) => row.slice(2).trimEnd())
    .join('\n')
    .trim()
  return { text, below: rows.slice(end).join('\n') }
}

/** Anything on the screen that says a turn still runs, wherever it stands. */
export const running = (screen: string) =>
  /\besc to interrupt\b/i.test(screen) || /^\s*[·✢✳✶✻✽*] \S.*…/m.test(screen)

export const REST = 3000
/** Calls back once the screen has shown the same text for a while. */
export function rest(text: () => string, then: () => void) {
  let last = ''
  let timer: ReturnType<typeof setTimeout> | undefined
  return {
    /** A repaint of the same text does not start the wait again; an event does. */
    watch(again = false) {
      const now = text()
      if (!again && timer && now === last) {
        return
      }
      last = now
      clearTimeout(timer)
      timer = setTimeout(then, REST)
      timer.unref?.()
    },
    stop: () => clearTimeout(timer)
  }
}

/** What the screen of one program says: the words in its input box, and what it asks. */
export function screenReads(parser: ReturnType<typeof usageScreen>, agent: Program) {
  return {
    typed: () => boxText(parser.solid(), agent),
    // Beside its input box only the rows under it count: a reply may well quote such words, and Codex
    // shows a message of the person's like a marked choice ("› No, go on"). A question of Codex's own
    // stands in place of its box, its marked choice with a number: then the whole screen counts.
    veto: () => {
      const found = inputBox(parser.text(), agent)
      const box = agent === 'codex' && /^\d+\.\s/.test(found?.text ?? '') ? undefined : found
      return terminalDialog(box ? box.below : parser.text(), agent === 'claude')
    },
    /** Claude's own row under its box says so, not words of a helper or of a status line. */
    bypass: () =>
      agent === 'claude' &&
      /^\s*⏵⏵ bypass permissions on\b/m.test(inputBox(parser.text(), agent)?.below ?? ''),
    /** Which choice is marked in Claude's question about an old chat: it stands in place of the box. */
    oldChat: () =>
      agent === 'claude' && !inputBox(parser.text(), agent)
        ? oldChatChoice(parser.text())
        : undefined
  }
}

/**
 * The screen has been still for three seconds. With an empty input box and no sign of work the
 * program is at its idle prompt, so nothing may go on saying or waiting for anything else.
 */
export function restingAt(now: {
  box?: string
  runs: boolean
  asks: boolean
  question: boolean
  working: boolean
  ends: boolean
  failed?: { ours: boolean }
  /** What was typed began a turn, by its later hooks: only the hook of its beginning is missing. */
  began?: boolean
  /** The pause after the last time Enter was pressed on it again is over. */
  due: boolean
  manual: boolean
  /** Codex says "session started" only with its first turn: until then its empty box is the sign. */
  fresh?: boolean
}) {
  if (now.box === undefined) {
    return
  }
  if (now.question) {
    if (now.asks) {
      return
    }
    // The question is gone and the input box is back: it was answered, or turned away.
    return 'answered' as const
  }
  if (now.runs || now.asks) {
    return
  }
  if (now.working) {
    return !now.box && now.ends ? ('turn over' as const) : undefined
  }
  if (now.began && !now.box) {
    return 'went in' as const
  }
  if (now.failed) {
    // Gone from the box and no turn began: it never went in. Still there and still ours: Enter
    // again, as often as it takes, with growing pauses. Words of the person's own wait for them.
    return now.box
      ? now.failed.ours && now.due
        ? ('press enter again' as const)
        : undefined
      : ('typed text gone' as const)
  }
  return (now.manual || now.fresh) && !now.box ? ('idle prompt' as const) : undefined
}
