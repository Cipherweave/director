import { afterAll, describe, expect, it, vi } from 'vitest'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

vi.mock('electron', () => ({
  app: { getVersion: () => '1.0.0' },
  dialog: {},
  ipcMain: { on: () => undefined }
}))
import { doubtful, settleTyped } from './typed-before'
import { nextQueued } from './queue'
import { rowsFrom, type Place } from './unread'
import { saveBoard, type Chat } from './shared'

const dir = mkdtempSync(join(tmpdir(), 'typed-before-'))
afterAll(() => rmSync(dir, { recursive: true, force: true }))
const at = Date.now() - 60000
const row = (content: string, more: object = {}, when = at + 300) =>
  JSON.stringify({
    type: 'user',
    timestamp: new Date(when).toISOString(),
    message: { role: 'user', content },
    ...more
  })
const queue = (content: string) =>
  JSON.stringify({
    type: 'queue-operation',
    operation: 'enqueue',
    timestamp: new Date(at + 300).toISOString(),
    content
  })
const chat = (more: object) =>
  ({
    id: 'a',
    name: 'Roof',
    agent: 'claude',
    interactive: true,
    state: 'Waiting',
    messages: [],
    ...more
  }) as unknown as Chat
/** The app ends with this chat as it is, and opens it again over this saved chat. */
async function reopened(node: Chat, rows: string[] | Error) {
  const n = JSON.parse(JSON.stringify(saveBoard({ nodes: [node], areas: [], run: 'r' }))).nodes[0]
  const path = join(dir, 'chat.jsonl')
  if (!(rows instanceof Error)) {
    writeFileSync(path, rows.map((r) => `${r}\n`).join(''))
  }
  const last = { session: 's', path, bytes: 0 }
  const read = (p: Place) =>
    rows instanceof Error ? Promise.reject(rows) : rowsFrom(p.path, p.bytes)
  await settleTyped(n, read, last, Date.now())
  const waiting = (n.queued ?? []).filter((q: { from: string }) => q.from !== 'Director app')
  return {
    waits: waiting.map((q: { text: string; tried?: string }) => q.text),
    left: waiting.some((q: { tried?: string }) => q.tried),
    says: n.messages.map((m: { text: string }) => m.text),
    goes: (n.queued ?? []).length - waiting.length
  }
}
const place = (...before: string[]) => ({
  session: 's',
  path: join(dir, 'chat.jsonl'),
  bytes: before.reduce((sum, r) => sum + Buffer.byteLength(`${r}\n`), 0)
})
const mine = (text: string, before: string[] = []) =>
  chat({ outgoing: { text, from: 'You', at, in: place(...before) } })
const DOUBT = 'This message may not have arrived. Send it again if it does not answer.'

describe('words on their way as the program ended', () => {
  it('that stand behind their place do not go in again, whatever the clocks say', async () => {
    const old = row('Paint it')
    for (const when of [at - 20000, at + 300, at + 90000]) {
      const r = await reopened(mine('Paint\tit', [old]), [old, row('Paint    it', {}, when)])
      expect(r).toEqual({ waits: [], left: false, says: ['Paint\tit'], goes: 1 })
    }
  })
  it('that are not there, or were never read, go in', async () => {
    const old = row('Paint it')
    for (const rows of [
      [],
      [row('Hello')],
      [queue('Paint it')],
      [row('Paint it', { isSidechain: true })]
    ]) {
      expect(await reopened(mine('Paint it', [old]), [old, ...rows])).toMatchObject({
        waits: ['Paint it'],
        left: false,
        goes: 0
      })
    }
  })
  it('without their place are doubted once the same words stand there', async () => {
    const n = () => chat({ outgoing: { text: 'go', from: 'You', at } })
    expect(await reopened(n(), [row('go')])).toMatchObject({ waits: [], says: ['go', DOUBT] })
    expect((await reopened(n(), [])).waits).toEqual(['go'])
  })
  it('that are a command are never sent again on a guess', async () => {
    const ran = (name: string) => row(`<command-name>${name}</command-name>`)
    for (const rows of [[], [ran('/clear')], [ran('/compact')]]) {
      const r = await reopened(mine('/compact'), rows)
      expect(r).toMatchObject({ waits: [], says: ['/compact', DOUBT] })
    }
    // Before its place it is the row of an earlier one.
    const r = await reopened(mine('/compact', [ran('/compact')]), [ran('/compact')])
    expect(r.says).toEqual(['/compact', DOUBT])
  })
  it('of another agent are known by their id, whatever the clocks say', async () => {
    const n = () =>
      chat({
        outgoing: {
          text: 'Paint it',
          from: 'Maya',
          at,
          by: { head: 'x', id: '0a1b2c3d' }
        }
      })
    const words = 'From “Maya” (message 0a1b2c3d):\nPaint it'
    expect((await reopened(n(), [row(words, {}, at - 900000)])).waits).toEqual([])
    expect((await reopened(n(), [row('Paint it')])).waits).toEqual(['Paint it'])
  })
  it('that nobody can look up are shown to the person, and not sent', async () => {
    const held = Object.assign(new Error('held'), { code: 'EACCES' })
    const r = await reopened(mine('Paint it'), held)
    expect([r.waits, r.says]).toEqual([[], ['Paint it', DOUBT]])
    expect((await reopened(mine('/compact'), [row('Hello')])).waits).toEqual([])
  })
  it('that only waited go in, and are said where the same words stand there already', async () => {
    const waits = chat({ queued: [{ text: 'go', from: 'You', at }] })
    expect((await reopened(waits, [row('Hello')])).waits).toEqual(['go'])
    expect(await reopened(waits, [row('go')])).toMatchObject({ waits: [], says: ['go', DOUBT] })
  })
  it('wait until they are looked up; without hooks that never comes, and they are shown', () => {
    const q = { text: 'Paint it', from: 'You', at, tried: 'Paint it' }
    const n = chat({ queued: [q] })
    const say = vi.fn()
    nextQueued(n, () => false, say)
    doubtful(n)
    expect([say.mock.calls, n.queued]).toEqual([[], [q]])
    n.mapUnavailable = true
    doubtful(n)
    expect([n.queued, n.messages.length]).toEqual([undefined, 2])
  })
})
