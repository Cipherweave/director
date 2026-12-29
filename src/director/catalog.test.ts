// The models a program offers, while that program is updated and the app stays open.
import { EventEmitter } from 'node:events'
import { PassThrough } from 'node:stream'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { View } from './shared'

const program = vi.hoisted(() => ({ offers: [] as string[], asked: 0 }))
vi.mock('./runtime', async (original) => ({
  ...(await original<object>()),
  stopProgram: () => undefined,
  launchProgram: () => {
    program.asked++
    const child = Object.assign(new EventEmitter(), {
      stdin: new PassThrough(),
      stdout: new PassThrough(),
      stderr: new PassThrough()
    })
    child.stdin.on('data', (data: Buffer) => {
      for (const line of data.toString().trim().split('\n')) {
        const { id } = JSON.parse(line)
        const data = program.offers.map((model) => ({ model }))
        if (id === 1 || (id === 2 && data.length)) {
          child.stdout.write(`${JSON.stringify({ id, result: { data } })}\n`)
        } else if (id === 2) {
          child.emit('close')
        }
      }
    })
    return child
  }
}))
import { models, validateModel } from './catalog'

let folders = 0
const view = () =>
  ({ folder: `/demo/${++folders}`, available: ['codex'], settings: {} }) as unknown as View
const ids = async (v: View) => {
  const { codex } = (await models(v)) as { codex: { id: string; source: string }[] }
  return [codex[0].source, ...codex.map((m) => m.id)]
}
beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] })
  program.asked = 0
})
afterEach(() => vi.useRealTimers())

it('shows and takes the models of a program that was updated while the app is open', async () => {
  const v = view()
  program.offers = ['gpt-6.1-sol']
  expect(await ids(v)).toEqual(['program', 'gpt-6.1-sol'])
  await expect(validateModel(v, 'codex', 'gpt-6.3-astra')).rejects.toThrow(/did not list/)
  expect(program.asked).toBe(1)
  program.offers = ['gpt-6.3-astra', 'gpt-6.2-sol']
  vi.setSystemTime(Date.now() + 61000)
  expect(await ids(v)).toEqual(['program', 'gpt-6.3-astra', 'gpt-6.2-sol'])
  await validateModel(v, 'codex', 'gpt-6.3-astra')
  expect(program.asked).toBe(2)
})

it('keeps the last list when the program does not answer, and asks again later', async () => {
  const v = view()
  program.offers = ['gpt-6.2-sol']
  await ids(v)
  program.offers = []
  vi.setSystemTime(Date.now() + 61000)
  expect(await ids(v)).toEqual(['program', 'gpt-6.2-sol'])
  program.offers = ['gpt-6.3-astra']
  vi.setSystemTime(Date.now() + 61000)
  expect(await ids(v)).toEqual(['program', 'gpt-6.3-astra'])
})

it('an empty first answer does not stand until the app is closed', async () => {
  const v = view()
  program.offers = []
  expect((await ids(v))[0]).toBe('fallback')
  program.offers = ['gpt-6.3-astra']
  vi.setSystemTime(Date.now() + 61000)
  expect(await ids(v)).toEqual(['program', 'gpt-6.3-astra'])
})
