import { expect, it } from 'vitest'
import { startQuestion, terminalDialog } from './terminal-dialog'

// The screen Codex 0.160 shows in a folder it has not been told to trust.
const screen = `
  Folder access
  /home/sam/work/new

  Trust this folder? Codex can read, edit, and run files here,
  subject to your permission settings. Folder settings can run
  code automatically, even without a model request. Continue
  only if you trust these files. Your trust decision will be
  saved.

› 1. Trust and continue
  2. Quit

  enter continue · esc quit
`

it("knows Codex's folder trust question and says what to press", () => {
  expect(terminalDialog(screen)).toBe('codex folder trust')
  expect(startQuestion('codex folder trust')).toBe(
    'Codex asks whether it may work in this folder. Open Terminal and press Enter on “Trust and continue”, or choose the other answer to turn it down.'
  )
})

it('a reply that only mentions trusting a folder is no question', () => {
  expect(terminalDialog('• You can trust this folder? Codex asks that once.\n\n› ')).toBe('')
})
