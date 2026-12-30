import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { keepWorkingAtClose, PAGE, workingAtClose } from './at-close'
import type { View } from './shared'
import { chat, manager, world } from './team-world'

it('names everyone in the middle of work with row and chat, and nobody else', () => {
  const busy = manager('Water', { state: 'Working', conversation: 'c-1' })
  const { board } = world(
    busy,
    chat('Roses', 'Water', { state: 'Waiting for you', question: true }),
    chat('Rested', 'Water'),
    chat('Gone', 'Water', { state: 'Working', archived: true }),
    chat('A command', 'Water', { state: 'Working', observed: 'x', helper: 'Process' })
  )
  board.areas = [
    {
      id: 'a',
      name: 'Water',
      manager: busy.id,
      checks: [{ id: '1', text: 'The pond\nis full', state: 'doing', revision: 1 }]
    }
  ]
  const text = workingAtClose([{ board } as View])
  expect(text).toContain('In the middle of work: 2.')
  expect(text).toMatch(
    /- Water \(Claude, under .+\); was working; row: The pond is full; chat c-1\n/
  )
  expect(text).toMatch(/- Roses \(Claude, under Water\); asked something/)
  expect(text).not.toMatch(/Rested|Gone|A command/)
  const folder = mkdtempSync(join(tmpdir(), 'at-close-'))
  try {
    keepWorkingAtClose(folder, [{ board } as View])
    expect(readFileSync(join(folder, PAGE), 'utf8')).toContain('- Water')
    // A folder that is gone does not hold up the end of the app.
    keepWorkingAtClose(join(folder, 'none'), [])
  } finally {
    rmSync(folder, { recursive: true, force: true })
  }
})
