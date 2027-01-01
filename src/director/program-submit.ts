import { bare, claudeBox, otherBox, showsEndOf } from './claude-box'
import { terminalDialog } from './terminal-dialog'
import type { usageScreen } from './usage-screen'
import { isTyped } from './unread'

const quietMs = 700
const maxWaitMs = 5000
// A big chat just reopened draws a paste far later than that.
const maxUnseenMs = 60000
/** So long it waits for the input box before the message goes back to those that wait. */
const maxClosedMs = 1500
const confirmMs = 10000
const lookAgainMs = 60
/** Ctrl+S: Claude puts the words in its box aside and brings them back after the next Enter. */
const ASIDE = '\x13'

/** Enter behind a backslash is a new line for Claude and sends nothing: a space keeps them apart. */
const sendable = (text: string) => (text.endsWith('\\') ? `${text} ` : text)

const inputBox = (screen: string) => claudeBox(screen)?.text ?? ''
/**
 * A question of the program, read where Claude draws one: in place of its input box, or under it.
 * Never the box itself: our own text there ("Yes, go ahead") is no menu, and read as one it held
 * the message, and every later one, for ever.
 */
const dialogOn = (screen: string) => {
  const box = claudeBox(screen)
  return box && otherBox(box) ? 'list of sessions' : terminalDialog(box ? box.below : screen)
}
/** What must stand still before Enter: the box alone, the rows around it move while Claude works. */
const look = (screen: string) => claudeBox(screen)?.text ?? screen

export function claudeSubmission(
  parser: ReturnType<typeof usageScreen>,
  write: (frame: object) => void,
  allowed: () => boolean,
  report: (state: 'sending' | 'unsent', reason: string, touched?: boolean) => void,
  record: (reason: string) => void,
  entered: () => void,
  /** All output is drawn, nothing is asked, and the box is there if the program may be at work. */
  open: () => boolean,
  /** Not typed after all: it waits again, for the box or for words that cannot be put aside. */
  back: (over: false | 'box' | 'words') => void,
  /** Notes how long the saved chat is. Nothing is typed before that is known. */
  place?: () => Promise<void>,
  /** The person has begun a line in Terminal, whether or not Claude has drawn it. */
  begun = () => false
) {
  let draft:
    | {
        images: string[]
        pasted: number
        caption: string
        captionSent?: boolean
        prefix: string
        before: string
        /** Nothing stood in the box before ours, so whatever stands there after is ours. */
        empty: boolean
        /** Enter was pressed on it: from then on it is never typed a second time. */
        sent?: boolean
        /** The person typed into the terminal while it stood there: only they may send it now. */
        touched?: boolean
        since: number
        /** When the person's own half typed words were put aside for it. */
        aside?: number
        /** `opening`: nothing of it is typed yet. */
        phase: 'opening' | 'typing' | 'confirming' | 'failed' | 'invalid'
      }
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
  /** Nothing of it was typed: it goes back whole. */
  function giveBack(over: false | 'box' | 'words') {
    clear()
    back(over)
  }
  function fail(reason: string, invalid = true, touched = false) {
    if (draft?.phase === 'opening') {
      return touched ? undefined : giveBack(false)
    }
    if (draft?.phase === 'confirming') {
      // Enter was pressed on it: only its receipt, or the box later, says what became of it.
      draft.touched ||= touched
      return
    }
    if (draft && touched) {
      draft.touched = true
    }
    if (!draft || draft.phase === 'invalid') {
      return
    }
    stopTimers()
    draft.phase = invalid ? 'invalid' : 'failed'
    report('unsent', reason, draft.touched)
  }
  function caption(screen: string) {
    const box = inputBox(screen)
    if (!draft?.images.length) {
      return box
    }
    const chips = /^(?:\s*\[Image #\d+\])+/.exec(box)?.[0] ?? ''
    if ((chips.match(/\[Image #\d+\]/g)?.length ?? 0) !== draft.pasted) {
      return
    }
    return box.slice(chips.length).trimStart()
  }
  /** The end of our text stands there, its beginning scrolled out of a low terminal. */
  const endShown = (screen: string) => {
    const box = claudeBox(screen)
    return !!draft && !!box && showsEndOf(box, draft.caption)
  }
  /** What is typed there, without the program's own faint example. */
  const typedIn = () => claudeBox(parser.solid())?.text.trim()
  function matches(screen: string) {
    if (draft && draft.pasted === draft.images.length && endShown(screen)) {
      return true
    }
    const box = caption(screen)
    if (draft?.images.length) {
      if (draft.pasted !== draft.images.length || box == null) {
        return false
      }
      if (!draft.caption.trim()) {
        return !box.trim()
      }
      return box.startsWith(draft.prefix) || /^\[Pasted text\b/.test(box)
    }
    return (
      !!draft &&
      !!box?.trim() &&
      box !== draft.before &&
      (box.startsWith(draft.prefix) || /^\[Pasted text\b/.test(box) || (draft.empty && !!typedIn()))
    )
  }
  /** The words of the person that were put aside for ours are back. */
  const theirs = (text: string) => !draft?.empty && text.trim() === draft?.before.trim()
  /** Nothing of ours stands in the box. */
  function gone(screen: string) {
    const box = claudeBox(parser.solid())
    const mine = (text: string) =>
      bare(text).includes(bare(draft!.caption)) ||
      (/\[(?:Pasted text|Image) #\d+/.test(text) && !theirs(text))
    return !!draft && !!box && !mine(box.text) && !endShown(screen)
  }
  /** Ours to send again: nobody typed into the terminal, and the box shows our text and only that. */
  function ours(screen: string) {
    const failed = draft?.phase === 'failed' && matches(screen)
    if (!draft || draft.touched || (!failed && (draft.images.length || !bare(draft.caption)))) {
      return false
    }
    const text = typedIn() ?? ''
    const pasted = /^\[Pasted text #\d+[^\]]*\]$/.test(text) && !theirs(text)
    return failed || bare(text) === bare(draft.caption) || pasted || endShown(screen)
  }
  function enter() {
    if (draft?.phase !== 'typing') {
      return
    }
    const screen = parser.text()
    if (allowed() && !dialogOn(screen) && look(screen) !== lastScreen) {
      lastScreen = look(screen)
      waitForQuiet()
      return
    }
    if (!allowed() || dialogOn(screen) || !matches(screen)) {
      fail('quiet prompt not verified', false)
      return
    }
    clearTimeout(deadline)
    record('verified return')
    write({ data: '\r' })
    sent()
  }
  function pasteNext() {
    if (!draft || !allowed() || dialogOn(parser.text())) {
      fail('prompt changed during attachment paste')
      return
    }
    const image = draft.images[draft.pasted]
    const text = image || sendable(draft.caption)
    if (image) {
      draft.pasted++
    }
    write({ data: `\x1b[200~${text}\x1b[201~` })
  }
  function waitForQuiet() {
    clearTimeout(quiet)
    quiet = setTimeout(enter, quietMs)
  }
  function arm() {
    lastScreen = look(parser.text())
    deadline = setTimeout(() => fail('screen not quiet in 5 seconds', false), maxWaitMs)
    report('sending', 'awaiting UserPromptSubmit')
    waitForQuiet()
  }
  /** Enter was pressed. Without a word of a hook what the box shows decides (`failed`). */
  function confirm(ms = confirmMs, total = confirmMs) {
    const before = parser.text()
    clearTimeout(timeout)
    timeout = setTimeout(() => {
      if (!draft) {
        return
      }
      // Not one row changed: a big chat just reopened draws nothing yet, so this says nothing.
      // And a command that left the box may wait in Claude's own queue until its turn is over.
      const waits = parser.text() === before && !typedIn() && total < maxUnseenMs
      if (waits || (draft.caption.startsWith('/') && !ours(parser.text()))) {
        confirm(ms, total + ms)
      } else {
        draft.phase = 'failed'
        report('unsent', 'no UserPromptSubmit in 10 seconds', draft.touched)
      }
    }, ms)
  }
  function sent() {
    draft!.phase = 'confirming'
    draft!.sent = true
    confirm()
    entered()
  }
  /**
   * Text goes in as one single write with its Enter, and with Ctrl+S before it if the person's own
   * words stand there: what they type meanwhile can then never be sent along.
   */
  function type() {
    if (draft?.phase !== 'opening') {
      return
    }
    const box = claudeBox(parser.text())
    const free = open() && !dialogOn(parser.text())
    // Claude takes keys in their order: what it has not drawn yet is put aside all the same.
    const words = typedIn() || (!draft.aside && !box?.stashed && begun())
    const images = draft.images.length > 0
    if (!free || (words && (box?.stashed || (images && draft.aside)))) {
      if (Date.now() - (draft.aside ?? draft.since) > (draft.aside ? maxWaitMs : maxClosedMs)) {
        giveBack(free ? 'words' : 'box')
      } else {
        quiet = setTimeout(type, lookAgainMs)
      }
      return
    }
    if (words && !draft.aside) {
      record('words in the box put aside')
      draft.aside = Date.now()
      if (images) {
        write({ data: ASIDE })
        quiet = setTimeout(type, lookAgainMs)
        return
      }
    }
    draft.before = inputBox(parser.text())
    draft.empty = !words
    if (images) {
      draft.phase = 'typing'
      arm()
      clearTimeout(quiet)
      pasteNext()
      return
    }
    report('sending', 'awaiting UserPromptSubmit')
    record('typed with its return')
    write({ data: `${words ? ASIDE : ''}\x1b[200~${sendable(draft.caption)}\x1b[201~\r` })
    sent()
  }
  return {
    start(text: string, images: string[] = []) {
      const chars = Array.from(images.length ? text.trimStart() : text)
      if (images.length && !parser.paste()) {
        throw new Error('Check the image input in Terminal before sending.')
      }
      draft = {
        images,
        pasted: 0,
        caption: text,
        prefix: chars.slice(0, 20).join(''),
        before: '',
        empty: true,
        since: Date.now(),
        phase: 'opening'
      }
      const mine = draft
      if (place) {
        void place().then(() => {
          if (draft === mine) {
            mine.since = Date.now()
            type()
          }
        })
      } else {
        type()
      }
    },
    /** Our whole text stands in the box, and only that: Enter once more. */
    retry() {
      const screen = parser.text()
      const stuck = draft?.phase === 'failed' || draft?.phase === 'invalid'
      if (!stuck || !allowed() || dialogOn(screen) || !ours(screen)) {
        throw new Error('Check the text in Terminal. Nothing was sent.')
      }
      report('sending', 'awaiting UserPromptSubmit')
      record('verified return')
      write({ data: '\r' })
      sent()
    },
    inspect() {
      if (draft?.phase === 'typing') {
        const screen = parser.text()
        if (look(screen) !== lastScreen) {
          lastScreen = look(screen)
          if (draft.images.length && !draft.captionSent) {
            if (caption(screen) !== '') {
              return
            }
            if (draft.pasted < draft.images.length) {
              pasteNext()
              return
            }
            draft.captionSent = true
            if (draft.caption.trim()) {
              pasteNext()
              return
            }
          }
          waitForQuiet()
        }
      }
    },
    clear,
    fail,
    /** A turn began. With other words, or before anything of ours was typed, it is not ours. */
    receipt(prompt?: string) {
      const text = draft && draft.phase !== 'opening' ? draft.caption : undefined
      if (text !== undefined && (prompt === undefined || isTyped(prompt, { text }))) {
        clear()
      }
    },
    dialog: () => !!dialogOn(parser.text()),
    /** Typed, or meant to be, and not sent. `ours` = the box shows our text and nobody typed. */
    failed: () =>
      draft && (draft.phase === 'failed' || draft.phase === 'invalid')
        ? {
            ours: ours(parser.text()),
            sent: !!draft.sent,
            gone: gone(parser.text())
          }
        : undefined,
    active: () => !!draft,
    /** Some of it may stand in the box. */
    typed: () => !!draft && draft.phase !== 'opening',
    gone: () => gone(parser.text()),
    /** Words in the box that cannot be put aside, because others already are. */
    stashed: () => !!claudeBox(parser.text())?.stashed
  }
}
