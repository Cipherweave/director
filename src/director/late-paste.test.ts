// A big chat just reopened draws our long paste late, and only as a placeholder. Without the
// queue: what the screen guard alone does with it.
import { afterEach, expect, it, vi } from 'vitest'
import { programScreen } from './program-screen'
import { duties } from './readback'

const rule = '─'.repeat(40)
const page = (box: string | undefined) =>
  box === undefined
    ? '\x1b[2J\x1b[HLoading the conversation'
    : `\x1b[2J\x1b[H● Done.\r\n${rule}\r\n❯ ${box}\r\n${rule}\r\n  ? for shortcuts`
const chip = '[Pasted text #2 +8 lines]'
afterEach(() => vi.useRealTimers())

it.each([
  [2000, ''],
  [8000, ''],
  [20000, '']
])('echo after %i ms', async (late, before) => {
  vi.useFakeTimers()
  const log: string[] = []
  let at = 0
  const guard = programScreen(
    '',
    (e) => e.screenState && log.push(`${Date.now() - at} ${e.screenState}`),
    (k) => (k as { data?: string }).data?.endsWith('\r') && log.push('ENTER'),
    () => false,
    (r) => log.push(`${Date.now() - at} (${r})`),
    'claude',
    true
  )
  const show = async (box: string | undefined) => {
    guard.feed(Buffer.from(page(box)))
    await vi.advanceTimersByTimeAsync(50)
  }
  await show(before)
  guard.event('SessionStart')
  await vi.advanceTimersByTimeAsync(2500)
  log.length = 0
  at = Date.now()
  guard.ask(duties)
  await vi.advanceTimersByTimeAsync(late)
  await show(chip)
  await vi.advanceTimersByTimeAsync(1000)
  // The program takes it.
  await show('')
  guard.event('UserPromptSubmit', duties)
  await vi.advanceTimersByTimeAsync(60000)
  expect(log.filter((s) => s.endsWith('unsent') || s.includes('typed text gone'))).toEqual([])
  expect(log.filter((s) => s === 'ENTER')).toHaveLength(1)
  guard.close()
})

it('types nothing while no input box is there, and says when it is', async () => {
  vi.useFakeTimers()
  const keys: string[] = []
  const said: string[] = []
  const guard = programScreen(
    '',
    (e) => (e.lost || e.covered !== undefined) && said.push(`${e.lost} ${e.covered}`),
    (k) => 'data' in k && keys.push(String(k.data)),
    () => false,
    () => {},
    'claude',
    true
  )
  const show = async (box: string | undefined) => {
    guard.feed(Buffer.from(page(box)))
    await vi.advanceTimersByTimeAsync(1000)
  }
  await show(undefined)
  guard.event('SessionStart')
  await vi.advanceTimersByTimeAsync(2500)
  guard.ask(duties)
  await vi.advanceTimersByTimeAsync(20000)
  expect([keys, said]).toEqual([[], ['once true']])
  await show('')
  expect(said).toEqual(['once true', 'undefined false'])
  guard.ask(duties)
  expect(keys).toHaveLength(1)
  guard.close()
})
