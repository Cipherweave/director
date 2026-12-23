// Noting a call may never change what the call does.
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { safe, watchStalls } from './stall-watch'

it('a file call still works while a library reads call sites', () => {
  const stop = watchStalls(join(mkdtempSync(join(tmpdir(), 'st-')), 'log'))
  const before = Error.prepareStackTrace
  Error.prepareStackTrace = (_e, sites) => sites
  let said: unknown
  try {
    said = require('node:fs').existsSync('/')
  } catch (e) {
    said = String(e)
  } finally {
    Error.prepareStackTrace = before
    stop()
  }
  expect(said).toBe(true)
})

it('writes a file kind only from the fixed list', () => {
  expect(safe('readFileSync', '/x/board.JSON')).toBe('.json')
  expect(safe('readFileSync', '/x/a.jsonl')).toBe('.jsonl')
  expect(safe('statSync', '/clients/client.acme')).toBe('other')
  expect(safe('statSync', '/x/folder')).toBe('other')
  expect(safe('closeSync', 7)).toBe('')
})
