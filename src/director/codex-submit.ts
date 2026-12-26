import type { usageScreen } from './usage-screen'
import { terminalDialog } from './terminal-dialog'

/** So long a new size waits for the message being typed. */
const maxSizeWaitMs = 10000

type Screen = ReturnType<typeof usageScreen>

function promptBox(screen: string, expected: string) {
  const lines = screen.split('\n')
  const start = lines.findLastIndex((line) => /^›(?:[ \u00a0]|$)/.test(line))
  if (start === -1) {
    return
  }
  // A helper's task includes an empty row before its hand-in instruction.
  let blanks = expected ? expected.split('\n').filter((s) => !s.trim()).length : 0
  const end = lines.findIndex((s, i) => i > start && !s.trim() && blanks-- === 0)
  if (end === -1) {
    return
  }
  const outside = [...lines.slice(0, start), ...lines.slice(end)].join('\n')
  if (terminalDialog(outside)) {
    return
  }
  // Codex redraws its logo, notices and hints around the box all the time: only the box counts.
  return { lines, start, end }
}

// A wrapped word may lose its separating space. Never match a substring or a paste chip.
function promptEcho(screen: string, expected: string) {
  const box = promptBox(screen, expected)
  if (!box) {
    return
  }
  const { lines, start, end } = box
  if (!(expected ? /^›[ \u00a0]/ : /^›(?:[ \u00a0]|$)/).test(lines[start])) {
    return
  }
  let offset = 0
  for (let i = start; i < end; i++) {
    const line = lines[i]
    if (i > start && line.trim() && !line.startsWith('  ')) {
      return
    }
    const part = line.slice(2).trimEnd()
    if (i > start) {
      if (expected[offset] === '\n') {
        offset++
      } else {
        if (!part || !lines[i - 1].trim()) {
          return
        }
        if (expected[offset] === ' ' && !expected.startsWith(part, offset)) {
          offset++
        }
      }
    }
    if (!expected.startsWith(part, offset)) {
      return
    }
    offset += part.length
  }
  if (offset === expected.length) {
    return box
  }
}

export function codexSubmission(
  parser: Screen,
  write: (frame: object) => void,
  allowed: () => boolean,
  report: (state: 'sending' | 'unsent', reason: string) => void,
  record: (reason: string) => void,
  entered: () => void
) {
  let draft:
    | {
        text: string
        typed: string
        snapshot?: string
        entered: boolean
        failed: boolean
        invalid: boolean
        /** The person typed into the terminal while it stood there: only they may send it now. */
        touched?: boolean
        bracketed: boolean
        size?: [number, number]
      }
    | undefined
  let timeout: ReturnType<typeof setTimeout> | undefined
  let settle: ReturnType<typeof setTimeout> | undefined
  /** A new size that came while a message was being typed. */
  let waiting: { take: () => void; timer: ReturnType<typeof setTimeout> } | undefined
  function takeSize() {
    const size = waiting
    waiting = undefined
    clearTimeout(size?.timer)
    size?.take()
  }
  function resize(cols: number, rows: number) {
    parser.resize(cols, rows)
    write({ cols, rows })
  }
  function restore() {
    if (draft?.size) {
      resize(...draft.size)
      draft.size = undefined
    }
  }
  function clear() {
    clearTimeout(timeout)
    clearTimeout(settle)
    restore()
    draft = undefined
    takeSize()
  }
  function fail(reason: string, invalid = true, touched = false) {
    if (!draft) {
      return
    }
    draft.touched ||= touched
    draft.invalid ||= invalid
    if (draft.failed) {
      return
    }
    clearTimeout(timeout)
    clearTimeout(settle)
    draft.failed = true
    if (touched || waiting) {
      restore()
    }
    report('unsent', reason)
    takeSize()
  }
  function arm() {
    report('sending', 'awaiting UserPromptSubmit')
    timeout = setTimeout(() => fail('no UserPromptSubmit in 10 seconds', false), 10000)
  }
  function paste() {
    if (!draft) {
      return
    }
    clearTimeout(timeout)
    // A Codex just started reads far later. Given up on, its text still arrives in the box, with
    // nobody to send it.
    timeout = setTimeout(() => fail('paste echo not seen in 60 seconds', false), 60000)
    const remaining = draft.text.slice(draft.typed.length)
    let chunk = remaining
    if (draft.bracketed) {
      // Keep the existing Codex paste sizes until its terminal has been measured.
      chunk = remaining.slice(0, 480).split('\n', 3).join('\n')
      if (chunk.length < remaining.length) {
        if (/[\uD800-\uDBFF]$/.test(chunk)) {
          chunk = chunk.slice(0, -1)
        }
        chunk = chunk.trimEnd() || chunk
      }
    }
    draft.typed += chunk
    draft.snapshot = undefined
    write({ data: draft.bracketed ? `\x1b[200~${chunk}\x1b[201~` : chunk })
  }
  function proof() {
    if (!draft || !allowed() || draft.invalid || draft.bracketed !== parser.paste()) {
      return
    }
    const screen = parser.text()
    const box = promptEcho(screen, draft.typed)
    if (!box) {
      return
    }
    return JSON.stringify(box.lines.slice(box.start, box.end))
  }
  /** Only an exact echo of our accepted prefix may be continued; human edits always veto it. */
  function ours() {
    return (
      !!draft &&
      !draft.touched &&
      !!draft.typed &&
      draft.bracketed === parser.paste() &&
      !!promptEcho(parser.text(), draft.typed)
    )
  }
  function inspect() {
    if (!draft || draft.invalid) {
      return
    }
    const snapshot = proof()
    if (!draft) {
      return
    }
    if (draft.entered || draft.failed) {
      if (draft.snapshot && draft.snapshot !== snapshot) {
        draft.invalid = true
      }
      return
    }
    if (draft.snapshot && draft.snapshot !== snapshot) {
      clearTimeout(settle)
      draft.snapshot = undefined
    }
    if (!snapshot || draft.snapshot) {
      return
    }
    draft.snapshot = snapshot
    const complete = draft.typed === draft.text
    record(complete ? 'exact prompt echo' : 'partial paste echoed')
    settle = setTimeout(
      () => {
        if (!draft || draft.failed || draft.invalid || draft.entered) {
          return
        }
        if (proof() !== snapshot) {
          draft.snapshot = undefined
          inspect()
          return
        }
        if (!complete) {
          paste()
          return
        }
        draft.entered = true
        clearTimeout(timeout)
        arm()
        record('verified return')
        write({ data: '\r' })
        entered()
      },
      complete ? 250 : 45
    )
  }
  return {
    start(text: string) {
      if (draft || !allowed() || !promptEcho(parser.solid(), '')) {
        throw new Error('Check the text in Terminal. Nothing was typed.')
      }
      if (!parser.paste() && text.includes('\n')) {
        throw new Error('Open Terminal for multiline input without bracketed paste.')
      }
      draft = {
        text,
        typed: '',
        entered: false,
        failed: false,
        invalid: false,
        bracketed: parser.paste()
      }
      arm()
      if (!text.includes('\n') && !text.endsWith('\\') && Buffer.byteLength(text) <= 48) {
        draft.typed = text
        // In one burst Codex reads the Enter as part of a paste and only adds a row.
        draft.entered = true
        write({ data: text })
        settle = setTimeout(() => {
          write({ data: '\r' })
          entered()
        }, 300)
        return
      }
      const [cols, rows] = parser.size()
      const height = text
        .split('\n')
        .reduce((count, line) => count + 1 + Math.floor(line.length / Math.max(1, cols - 5)), 0)
      if (height > Math.min(8, rows / 3)) {
        draft.size = [cols, rows]
        resize(Math.max(cols, 540), Math.min(600, Math.max(rows, 100, 4 * text.split('\n').length)))
      }
      paste()
    },
    retry() {
      // A changed screen since is no reason to give up: what counts is the box as it stands now.
      if (!draft?.failed || !allowed() || !ours()) {
        throw new Error('Check the text in Terminal. Nothing was sent.')
      }
      draft.entered = false
      draft.failed = false
      draft.invalid = false
      draft.snapshot = undefined
      clearTimeout(timeout)
      clearTimeout(settle)
      arm()
      inspect()
    },
    confirm(text?: string) {
      if (!draft) {
        return true
      }
      if (!draft.touched && draft.entered && text === draft.text) {
        record('whole submitted prompt confirmed')
        clear()
        return true
      }
      fail('submitted prompt differs from our task', true, true)
      return false
    },
    inspect,
    clear,
    fail,
    /**
     * A new size makes the program draw its box anew, and what was typed could not be proven any
     * more: it waits until the message is in or given up, the last one counts. Not for long.
     */
    resized(take: () => void) {
      if (!draft || draft.failed) {
        // The size from before a long message must not come back over this one.
        if (draft) {
          draft.size = undefined
        }
        take()
        return
      }
      const timer = waiting?.timer ?? setTimeout(() => fail('terminal resized'), maxSizeWaitMs)
      waiting = { take, timer }
    },
    /** Typed, or meant to be, and not sent. `ours` = the box shows our text and nobody typed. */
    failed: () => (draft?.failed ? { ours: ours(), sent: draft.entered } : undefined),
    active: () => !!draft,
    dialog: () =>
      !!draft && !promptEcho(parser.text(), draft.typed) && !!terminalDialog(parser.text())
  }
}
