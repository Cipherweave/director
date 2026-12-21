import { expect, it } from 'vitest'
import { turns } from './turns'

const later = (ms: number) => new Promise<void>((r) => setTimeout(r, ms))

it('runs one after the other, and a failure does not stop the next', async () => {
  const seen: string[] = []
  const turn = turns(() => undefined, 40)
  const a = turn('a', async () => {
    await later(10)
    seen.push('a')
    throw new Error('no')
  })
  const b = turn('b', async () => {
    seen.push('b')
    return 2
  })
  await expect(a).rejects.toThrow('no')
  expect(await b).toBe(2)
  expect(seen).toEqual(['a', 'b'])
})

it('answers with words when its turn does not come, says what it waited for, and never runs later', async () => {
  const lines: string[] = []
  const seen: string[] = []
  const turn = turns((line) => lines.push(line), 30)
  const slow = turn('closeTab', () => later(90))
  const open = turn('resumeClaude', async () => void seen.push('open'), false)
  await expect(open).rejects.toThrow('still busy')
  expect(lines).toEqual(['command resumeClaude gave up after 30 ms, waiting for closeTab'])
  await slow
  await turn('next', async () => void seen.push('next'))
  expect(seen).toEqual(['next'])
})

it('a command that has begun is never cut off', async () => {
  const turn = turns(() => undefined, 20)
  expect(await turn('resumeClaude', () => later(60).then(() => 'done'), false)).toBe('done')
})
