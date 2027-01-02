import type { usageScreen } from './usage-screen'
import { cells } from './char-width'
import { codexBox, codexRule } from './codex-box'
import { terminalDialog } from './terminal-dialog'

/** So long a new size waits for the message being typed. */
const maxSizeWaitMs = 10000
/** So long a message waits until Codex has drawn itself at the size that shows all of it. */
const maxDrawMs = 1000
/** And so long until it shows what was typed. */
const maxEchoMs = 60000
/**
 * And so long after Enter until its turn is told. Measured on a busy computer: Codex opens its tools first
 * and took over a minute. Its words are in by then, so giving up would only end a good start.
 */
const maxTurnMs = 180000

/** The box is made no higher, and no wider. */
const MOST_ROWS = 600
const WIDE = 540

type Screen = ReturnType<typeof usageScreen>

const rowsOf = (text: string, cols: number) =>
  text
    .split('\n')
    .reduce((count, line) => count + 1 + Math.floor(line.length / Math.max(1, cols - 5)), 0)
/**
 * What stands in Codex's box for a text it takes in one piece: more rows than a box can show are
 * given that way. The number is the text's own, so it proves that all of it arrived.
 */
const chip = (text: string) => `[Pasted Content ${Array.from(text).length} chars]`

/**
 * Codex's box, if it holds exactly these words. A wrapped word may lose the spaces before it. Never
 * match a substring or a paste chip.
 */
function promptEcho(screen: string, expected: string, cols: number) {
  const lines = screen.split('\n')
  const box = codexBox(lines)
  if (!box) {
    return
  }
  const { start, ruled } = box
  const words = expected.split('\n')
  const ends = (width: number) => endOfWords(lines, start, ruled, words, width)
  // Codex 0.180 puts an empty row after a full one; one that does not is read as well.
  const end = ends(cols - 3) ?? ends(Infinity)
  if (end === undefined) {
    return
  }
  const outside = [...lines.slice(0, start), ...lines.slice(end)].join('\n')
  if (terminalDialog(outside, false)) {
    return
  }
  // Codex redraws its logo, notices and hints around the box all the time: only the box counts.
  return { lines, start, end }
}

/** The row after these words, when the box holds them and nothing else. */
function endOfWords(
  lines: string[],
  start: number,
  ruled: boolean,
  words: string[],
  /** So many cells of a row hold words: two stand before them and one after. */
  width: number
) {
  if (!(words.join('') ? /^›[ \u00a0]/ : /^›(?:[ \u00a0]|$)/).test(lines[start])) {
    return
  }
  const over = (row: number) =>
    row < lines.length && (ruled ? codexRule(lines[row]) : !lines[row].trim())
  let row = start
  for (const [n, line] of words.entries()) {
    let offset = 0
    let last = ''
    // Spaces at the end of a row cannot be seen on a screen.
    for (let first = true; first || line.slice(offset).trim(); first = false) {
      if (
        row >= lines.length ||
        (row > start && lines[row].trim() && !lines[row].startsWith('  '))
      ) {
        return
      }
      const part = lines[row].slice(2).trimEnd()
      if (!part && line.slice(offset).trim()) {
        return
      }
      if (!first && !line.startsWith(part, offset)) {
        offset += /^ */.exec(line.slice(offset))![0].length
      }
      if (!line.startsWith(part, offset)) {
        return
      }
      offset += part.length
      last = part
      row++
    }
    // Codex puts an empty row after a line whose last row is full to the edge, its spaces included.
    const full = cells(last + line.slice(offset)) >= width
    const more = n < words.length - 1
    if (full && row < lines.length && !lines[row].trim() && (more || ruled)) {
      row++
    }
  }
  return over(row) ? row : undefined
}

export function codexSubmission(
  parser: Screen,
  write: (frame: object) => void,
  allowed: () => boolean,
  report: (state: 'sending' | 'unsent', reason: string, touched?: boolean) => void,
  record: (reason: string) => void,
  entered: () => void
) {
  let draft:
    | {
        text: string
        typed: string
        /** In one piece: this stands in the box for it. */
        chip?: string
        snapshot?: string
        entered: boolean
        /** The Enter itself is written: a command is typed 300 ms before that. */
        returned?: boolean
        failed: boolean
        invalid: boolean
        /** The person typed into the terminal while it stood there: only they may send it now. */
        touched?: boolean
        bracketed: boolean
        size?: [number, number]
        /** A step or the end of a turn came after our Enter: its beginning was not heard. */
        seen?: boolean
        /** Entered, and only the beginning of its turn is waited for. */
        slow?: boolean
      }
    | undefined
  let timeout: ReturnType<typeof setTimeout> | undefined
  let resizeWait: ReturnType<typeof setTimeout> | undefined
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
    clearTimeout(resizeWait)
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
    clearTimeout(resizeWait)
    draft.failed = true
    if (touched || waiting) {
      restore()
    }
    report('unsent', reason, draft.touched)
    takeSize()
  }
  function arm() {
    report('sending', 'awaiting UserPromptSubmit')
    // After Enter the composer is no longer evidence of delivery. Codex can keep the draft
    // visible during startup, redraw it, or open a question before the receipt reaches us.
    timeout = setTimeout(() => fail('no UserPromptSubmit in 3 minutes', false), maxTurnMs)
    resizeWait = setTimeout(() => {
      if (!draft) return
      draft.slow = true
      if (waiting) {
        draft.size = undefined
        takeSize()
      }
    }, maxSizeWaitMs)
  }
  /** Our words as the box shows them. */
  const echo = (screen: string) =>
    promptEcho(screen, draft?.chip ?? draft?.typed ?? '', parser.size()[0])
  function paste() {
    if (!draft) {
      return
    }
    clearTimeout(timeout)
    // A Codex just started reads far later. Given up on, its text still arrives in the box, with
    // nobody to send it.
    timeout = setTimeout(() => fail('paste echo not seen in 60 seconds', false), maxEchoMs)
    const remaining = draft.text.slice(draft.typed.length)
    let chunk = remaining
    if (draft.bracketed && !draft.chip) {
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
  /**
   * Codex 0.160 on a busy computer drops a paste that comes together with a new size. Its box stands
   * at the foot of its screen: below the old last row it has drawn itself at the new one.
   */
  function drawn(rows: number, until: number) {
    clearTimeout(settle)
    const moved = (promptEcho(parser.solid(), '', parser.size()[0])?.start ?? 0) >= rows
    const over = moved || Date.now() >= until
    settle = setTimeout(
      () => {
        if (!draft || draft.failed || draft.invalid) {
          return
        }
        if (over && allowed()) {
          paste()
        } else if (Date.now() < until + maxEchoMs) {
          // On a busy computer it is still drawing: nothing is typed yet, so it is only waited for.
          drawn(rows, until)
        } else {
          fail('no longer free after the new size', false)
        }
      },
      moved ? 50 : 100
    )
  }
  function proof() {
    if (!draft || !allowed() || draft.invalid || draft.bracketed !== parser.paste()) {
      return
    }
    const screen = parser.text()
    const box = echo(screen)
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
      !!echo(parser.text())
    )
  }
  function inspect() {
    // Nothing of it is typed while Codex draws itself at the new size.
    if (!draft || draft.invalid || !draft.typed) {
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
        draft.entered = draft.returned = true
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
      if (draft || !allowed() || !promptEcho(parser.solid(), '', parser.size()[0])) {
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
      report('sending', 'awaiting UserPromptSubmit')
      // Only a command: its menu opens around the box, so there is no echo to wait for.
      if (/^\/\S*$/.test(text)) {
        draft.typed = text
        // In one burst Codex reads the Enter as part of a paste and only adds a row.
        draft.entered = true
        arm()
        write({ data: text })
        settle = setTimeout(() => {
          if (!draft || draft.failed) return
          // A question that came up meanwhile would take our Enter as its answer.
          if (!allowed() || terminalDialog(parser.text(), false)) {
            fail('no longer free before Enter', false)
            return
          }
          draft.returned = true
          write({ data: '\r' })
          entered()
        }, 300)
        return
      }
      const [cols, rows] = parser.size()
      const wide = Math.max(cols, WIDE)
      if (draft.bracketed && 4 * rowsOf(text, wide) > MOST_ROWS) {
        draft.chip = chip(text)
        paste()
        return
      }
      if (rowsOf(text, cols) > Math.min(8, rows / 3)) {
        draft.size = [cols, rows]
        resize(wide, Math.min(MOST_ROWS, Math.max(rows, 100, 4 * text.split('\n').length)))
        drawn(rows, Date.now() + maxDrawMs)
        return
      }
      paste()
    },
    retry() {
      // A changed screen since is no reason to give up: what counts is the box as it stands now.
      if (!draft?.failed || !allowed() || !ours()) {
        throw new Error('Check the text in Terminal. Nothing was sent.')
      }
      draft.entered = draft.returned = false
      draft.failed = draft.slow = false
      draft.invalid = false
      draft.snapshot = undefined
      clearTimeout(timeout)
      clearTimeout(settle)
      report('sending', 'awaiting UserPromptSubmit')
      timeout = setTimeout(() => fail('paste echo not seen in 60 seconds', false), maxEchoMs)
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
    fail(reason: string, invalid = true, touched = false) {
      if (draft?.returned && !touched) return
      fail(reason, invalid, touched)
    },
    /**
     * A new size makes the program draw its box anew, and what was typed could not be proven any
     * more: it waits until the message is in or given up, the last one counts. Not for long.
     */
    resized(take: () => void) {
      if (!draft || draft.failed || draft.slow) {
        // The size from before a long message must not come back over this one.
        if (draft) {
          draft.size = undefined
        }
        take()
        return
      }
      // After Enter the size is released by arm, in ten seconds at most.
      const late = () => draft?.entered || fail('terminal resized')
      const timer = waiting?.timer ?? setTimeout(late, maxSizeWaitMs)
      waiting = { take, timer }
    },
    /** Typed, or meant to be, and not sent. `ours` = the box shows our text and nobody typed. */
    failed: () => (draft?.failed ? { ours: ours(), sent: !!draft.returned } : undefined),
    active: () => !!draft,
    /** A turn after our Enter, though no hook told its beginning. */
    turned() {
      if (draft?.returned) draft.seen = true
    },
    began: () => !!draft?.seen,
    /** Whether these are the words that are on their way. */
    ours: (text: string) => draft?.text === text,
    dialog: () => !!draft && !echo(parser.text()) && !!terminalDialog(parser.text(), false)
  }
}
