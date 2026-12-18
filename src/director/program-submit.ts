import { terminalDialog } from './terminal-dialog'
import type { usageScreen } from './usage-screen'

const quietMs = 700
const maxWaitMs = 5000

function inputBox(screen: string) {
  const rows = screen.split('\n')
  const rule = /^─{8,}\s*$/
  const start = rows.findLastIndex(
    (row, i) => /^❯(?:[ \u00a0]|$)/.test(row) && rule.test(rows[i - 1] ?? '')
  )
  if (start === -1) {
    return ''
  }
  const end = rows.findIndex((row, i) => i > start && rule.test(row))
  if (end === -1) {
    return ''
  }
  return rows
    .slice(start, end)
    .map((row) => row.slice(2))
    .join('\n')
}

export function claudeSubmission(
  parser: ReturnType<typeof usageScreen>,
  write: (frame: object) => void,
  allowed: () => boolean,
  report: (state: 'sending' | 'unsent', reason: string) => void,
  record: (reason: string) => void,
  entered: () => void
) {
  let draft:
    | { prefix: string; before: string; phase: 'typing' | 'confirming' | 'failed' | 'invalid' }
    | undefined
  let lastScreen = ''
  let deadline: ReturnType<typeof setTimeout> | undefined
  let quiet: ReturnType<typeof setTimeout> | undefined
  let timeout: ReturnType<typeof setTimeout> | undefined
  function stopTimers() {
    clearTimeout(quiet)
    clearTimeout(deadline)
    clearTimeout(timeout)
  }
  function clear() {
    stopTimers()
    draft = undefined
    lastScreen = ''
  }
  function fail(reason: string, invalid = true) {
    if (!draft || draft.phase === 'invalid') {
      return
    }
    stopTimers()
    draft.phase = invalid ? 'invalid' : 'failed'
    report('unsent', reason)
  }
  function matches(screen: string) {
    const box = inputBox(screen)
    return (
      !!draft &&
      !!box.trim() &&
      box !== draft.before &&
      (box.startsWith(draft.prefix) || /^\[Pasted text\b/.test(box))
    )
  }
  function enter() {
    if (draft?.phase !== 'typing') {
      return
    }
    const screen = parser.text()
    if (!allowed() || terminalDialog(screen) || screen !== lastScreen || !matches(screen)) {
      fail('quiet prompt not verified', false)
      return
    }
    clearTimeout(deadline)
    draft.phase = 'confirming'
    record('verified return')
    write({ data: '\r' })
    entered()
  }
  function waitForQuiet() {
    clearTimeout(quiet)
    quiet = setTimeout(enter, quietMs)
  }
  function arm() {
    lastScreen = parser.text()
    deadline = setTimeout(() => fail('screen not quiet in 5 seconds', false), maxWaitMs)
    report('sending', 'awaiting UserPromptSubmit')
    timeout = setTimeout(() => fail('no UserPromptSubmit in 10 seconds', false), 10000)
    waitForQuiet()
  }
  return {
    start(text: string) {
      const chars = Array.from(text)
      const paste = chars.length > 200 || text.includes('\n')
      draft = {
        prefix: chars.slice(0, 20).join(''),
        before: inputBox(parser.text()),
        phase: 'typing'
      }
      arm()
      write({ data: paste ? `\x1b[200~${text}\x1b[201~` : text })
    },
    retry() {
      const screen = parser.text()
      if (draft?.phase !== 'failed' || !allowed() || terminalDialog(screen) || !matches(screen)) {
        throw new Error('Check the text in Terminal. Nothing was sent.')
      }
      draft.phase = 'typing'
      arm()
    },
    inspect() {
      if (draft?.phase === 'typing') {
        const screen = parser.text()
        if (screen !== lastScreen) {
          lastScreen = screen
          waitForQuiet()
        }
      }
    },
    clear,
    fail,
    dialog: () => !!terminalDialog(parser.text()),
    active: () => !!draft
  }
}
