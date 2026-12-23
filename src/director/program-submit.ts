import { bare, claudeBox, showsEndOf } from './claude-box'
import { terminalDialog } from './terminal-dialog'
import type { usageScreen } from './usage-screen'

const quietMs = 700
const maxWaitMs = 5000
// A big chat just reopened draws a paste far later than that.
const maxUnseenMs = 60000

const inputBox = (screen: string) => claudeBox(screen)?.text ?? ''
/**
 * A question of the program, read where Claude draws one: in place of its input box, or under it.
 * Never the box itself: our own text there ("Yes, go ahead") is no menu, and read as one it held
 * the message, and every later one, for ever.
 */
const dialogOn = (screen: string) => {
  const box = claudeBox(screen)
  return terminalDialog(box ? box.below : screen)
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
        /** Enter was pressed on this try. */
        entered?: boolean
        /** The person typed into the terminal while it stood there: only they may send it now. */
        touched?: boolean
        phase: 'typing' | 'confirming' | 'failed' | 'invalid'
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
  function fail(reason: string, invalid = true, touched = false) {
    if (draft && touched) {
      draft.touched = true
    }
    if (!draft || draft.phase === 'invalid') {
      return
    }
    stopTimers()
    draft.phase = invalid ? 'invalid' : 'failed'
    report('unsent', reason)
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
  /**
   * The box holds our whole text and nothing else, read from the screen now. Whatever happened
   * while it was typed (a hook, a turn the program began by itself), Enter then sends only ours.
   */
  function exact(screen: string) {
    // Without the program's own faint example, which an empty box may show.
    const box = claudeBox(parser.solid())
    if (!draft || draft.images.length || !box || !bare(draft.caption)) {
      return false
    }
    const pasted = /^\[Pasted text #\d+[^\]]*\]$/.test(box.text.trim()) && draft.empty
    return bare(box.text) === bare(draft.caption) || pasted || endShown(screen)
  }
  /** Ours to send again: nobody typed into the terminal, and the box shows our own text. */
  function ours(screen: string) {
    if (!draft || draft.touched) {
      return false
    }
    return exact(screen) || (draft.phase === 'failed' && matches(screen))
  }
  /** Typed, and the box still looks as it did before. */
  const unseen = (screen: string) =>
    !draft?.images.length && (inputBox(screen) === draft?.before || !typedIn()) && !matches(screen)
  function enter() {
    if (draft?.phase !== 'typing') {
      return
    }
    const screen = parser.text()
    if (allowed() && !dialogOn(screen) && (screen !== lastScreen || unseen(screen))) {
      // A busy computer: the text has not reached the screen yet. The deadline still stands.
      lastScreen = screen
      waitForQuiet(matches(screen) ? quietMs : 100)
      return
    }
    if (!allowed() || dialogOn(screen) || !matches(screen)) {
      fail('quiet prompt not verified', false)
      return
    }
    clearTimeout(deadline)
    draft.phase = 'confirming'
    record('verified return')
    draft.sent = draft.entered = true
    write({ data: '\r' })
    timeout = setTimeout(() => fail('no UserPromptSubmit in 10 seconds', false), 10000)
    entered()
  }
  function pasteNext() {
    if (!draft || !allowed() || dialogOn(parser.text())) {
      fail('prompt changed during attachment paste')
      return
    }
    const image = draft.images[draft.pasted]
    const text = image || draft.caption
    if (image) {
      draft.pasted++
    }
    write({ data: `\x1b[200~${text}\x1b[201~` })
  }
  function waitForQuiet(ms = quietMs) {
    clearTimeout(quiet)
    quiet = setTimeout(enter, ms)
  }
  function arm() {
    lastScreen = parser.text()
    const late = () => fail('screen not quiet in 5 seconds', false)
    deadline = setTimeout(() => {
      // Nothing of it shows yet: it is not gone, only not drawn. Saying "unsent" now would
      // end a reload, and leave the text to appear later with nobody to send it.
      if (unseen(parser.text())) {
        deadline = setTimeout(late, maxUnseenMs - maxWaitMs)
      } else {
        late()
      }
    }, maxWaitMs)
    report('sending', 'awaiting UserPromptSubmit')
    waitForQuiet()
  }
  return {
    start(text: string, images: string[] = []) {
      const chars = Array.from(images.length ? text.trimStart() : text)
      if (images.length && (!parser.paste() || inputBox(parser.text()).includes('[Image #'))) {
        throw new Error('Check the image input in Terminal before sending.')
      }
      const paste = chars.length > 200 || text.includes('\n')
      draft = {
        images,
        pasted: 0,
        caption: text,
        prefix: chars.slice(0, 20).join(''),
        before: inputBox(parser.text()),
        empty: typedIn() === '',
        phase: 'typing'
      }
      arm()
      if (images.length) {
        clearTimeout(quiet)
        pasteNext()
        return
      }
      write({ data: paste ? `\x1b[200~${text}\x1b[201~` : text })
    },
    retry() {
      const screen = parser.text()
      const stuck = draft?.phase === 'failed' || draft?.phase === 'invalid'
      if (!stuck || !allowed() || dialogOn(screen) || !ours(screen)) {
        throw new Error('Check the text in Terminal. Nothing was sent.')
      }
      draft!.phase = 'typing'
      draft!.entered = false
      stopTimers()
      arm()
    },
    inspect() {
      if (draft?.phase === 'typing') {
        const screen = parser.text()
        if (screen !== lastScreen) {
          lastScreen = screen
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
    /**
     * The program says a turn began. With our text not yet entered, or still standing in the box,
     * that is another turn (a wake note), no receipt: our text stays ours and goes in afterwards.
     */
    receipt(prompt?: string) {
      const theirs = prompt !== undefined && prompt.trim() !== draft?.caption.trim()
      const waits = !draft?.entered || (theirs && exact(parser.text()))
      if (!waits || draft?.touched || (prompt !== undefined && !theirs)) {
        clear()
      }
    },
    dialog: () => !!dialogOn(parser.text()),
    /** Typed, or meant to be, and not sent. `ours` = the box shows our text and nobody typed. */
    failed: () =>
      draft && (draft.phase === 'failed' || draft.phase === 'invalid')
        ? { ours: ours(parser.text()), sent: !!draft.sent }
        : undefined,
    active: () => !!draft
  }
}
