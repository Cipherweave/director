import type { usageScreen } from './usage-screen'
import { terminalDialog } from './terminal-dialog'

type Screen = ReturnType<typeof usageScreen>

function promptBox(screen: string) {
  const lines = screen.split('\n')
  const start = lines.findLastIndex((line) => /^[❯›](?:[ \u00a0]|$)/.test(line))
  if (start === -1) {
    return
  }
  const rule = /^─{8,}\s*$/
  const claude = lines[start][0] === '❯'
  if (claude && !rule.test(lines[start - 1] ?? '')) {
    return
  }
  const end = lines.findIndex((s, i) => i > start && (claude ? rule.test(s) : !s.trim()))
  if (end === -1) {
    return
  }
  const outside = [...lines.slice(0, start), ...lines.slice(end)].join('\n')
  if (terminalDialog(outside)) {
    return
  }
  // Ignore blank padding and rule widths when the input grows or the PTY is resized.
  const surrounding = [
    lines.slice(0, claude ? start - 1 : start),
    lines.slice(claude ? end + 1 : end)
  ].map((rows) => rows.filter((row) => row.trim()).map((row) => row.trimEnd()))
  return { lines, start, end, claude, context: JSON.stringify(surrounding) }
}

// A wrapped word may lose its separating space. Never match a substring or a paste chip.
export function promptEcho(screen: string, expected: string) {
  const box = promptBox(screen)
  if (!box) {
    return
  }
  const { lines, start, end, claude } = box
  if (!/^[❯›][ \u00a0]/.test(lines[start])) {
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
        const previous = lines[i - 1].trimEnd()
        const word = part.split(' ')[0]
        const room = claude ? lines[start - 1].trimEnd().length - previous.length : 0
        if (claude && room > word.length + 3 && /^[ -~]+$/.test(previous.slice(2) + word)) {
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

export function submission(
  parser: Screen,
  write: (frame: object) => void,
  allowed: () => boolean,
  report: (state: 'sending' | 'unsent', reason: string) => void,
  record: (reason: string) => void
) {
  let draft:
    | {
        text: string
        typed: string
        snapshot?: string
        entered: boolean
        failed: boolean
        invalid: boolean
        bracketed: boolean
        context?: string
        size?: [number, number]
      }
    | undefined
  let timeout: ReturnType<typeof setTimeout> | undefined
  let settle: ReturnType<typeof setTimeout> | undefined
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
  }
  function fail(reason: string, invalid = true) {
    if (!draft) {
      return
    }
    draft.invalid ||= invalid
    if (draft.failed) {
      return
    }
    clearTimeout(timeout)
    clearTimeout(settle)
    draft.failed = true
    restore()
    report('unsent', reason)
  }
  function arm() {
    report('sending', 'awaiting UserPromptSubmit')
    timeout = setTimeout(() => fail('no UserPromptSubmit in 10 seconds', false), 10000)
  }
  function paste() {
    if (!draft) {
      return
    }
    const remaining = draft.text.slice(draft.typed.length)
    let chunk = remaining
    if (draft.bracketed) {
      // Claude collapses large individual pastes. Keep each echo visible.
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
    if (draft.context !== undefined && draft.context !== box.context) {
      if (!draft.entered) {
        fail('screen changed during paste')
      }
      return
    }
    return JSON.stringify([screen, parser.cursor()])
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
      fail('screen changed after echo')
      return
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
          fail('screen changed before submit')
          return
        }
        if (!complete) {
          paste()
          return
        }
        draft.entered = true
        record('verified return')
        write({ data: '\r' })
      },
      complete ? 250 : 45
    )
  }
  return {
    start(text: string) {
      if (!parser.paste() && text.includes('\n')) {
        throw new Error('Open Terminal for multiline input without bracketed paste.')
      }
      draft = {
        text,
        typed: '',
        entered: false,
        failed: false,
        invalid: false,
        context: promptBox(parser.text())?.context,
        bracketed: parser.paste()
      }
      arm()
      if (!text.includes('\n') && !text.endsWith('\\') && Buffer.byteLength(text) <= 48) {
        draft.typed = text
        draft.entered = true
        write({ data: `${text}\r` })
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
      if (
        !draft?.failed ||
        draft.invalid ||
        draft.typed !== draft.text ||
        !proof() ||
        (draft.snapshot && draft.snapshot !== proof())
      ) {
        throw new Error('Check the text in Terminal. Nothing was sent.')
      }
      draft.entered = false
      draft.failed = false
      draft.snapshot = undefined
      arm()
      inspect()
    },
    inspect,
    clear,
    fail,
    active: () => !!draft,
    echoed: () => !!draft && !!promptEcho(parser.text(), draft.typed)
  }
}
