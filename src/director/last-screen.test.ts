import { existsSync, mkdtempSync, rmSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { lastScreens } from './last-screen'

let root = ''
beforeEach(() => (root = mkdtempSync(join(tmpdir(), 'screens-'))))
afterEach(() => rmSync(root, { recursive: true, force: true }))

it('keeps the last picture of an agent and drops those of agents that are gone', async () => {
  const screens = lastScreens(root)
  await screens.keep('one', 'first')
  await screens.keep('one', 'second')
  await screens.keep('two', 'other')
  await screens.keep('one', '')
  expect([
    await screens.read('one'),
    await screens.read('two'),
    await screens.read('three')
  ]).toEqual(['second', 'other', ''])
  if (process.platform !== 'win32') {
    expect(statSync(join(root, 'screens/one.ansi')).mode & 0o77).toBe(0)
  }
  await screens.only(['one'])
  expect([await screens.read('one'), await screens.read('two')]).toEqual(['second', ''])
})
it('never leaves its own folder, and refuses what is far too large', async () => {
  const screens = lastScreens(root)
  await screens.keep('../out', 'x')
  await screens.keep('big', 'x'.repeat(600000))
  expect([
    existsSync(join(root, 'out.ansi')),
    await screens.read('../out'),
    await screens.read('big')
  ]).toEqual([false, '', ''])
})
it('does not rewrite a picture that has not changed', async () => {
  const screens = lastScreens(root)
  await screens.keep('one', 'same')
  const before = statSync(join(root, 'screens/one.ansi')).mtimeMs
  await new Promise((r) => setTimeout(r, 30))
  await screens.keep('one', 'same')
  expect(statSync(join(root, 'screens/one.ansi')).mtimeMs).toBe(before)
})
