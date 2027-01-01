import { mkdtempSync, writeFileSync, appendFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, describe, expect, it, vi } from 'vitest'
import { commandIn, lengthOf, rowOf, rowsFrom, stillUnread, unreadIn } from './unread'

const dir = mkdtempSync(join(tmpdir(), 'unread-'))
afterAll(() => rmSync(dir, { recursive: true, force: true }))
const at = Date.now()
const timestamp = new Date(at + 100).toISOString()
// Rows as Claude Code 2.1.357 writes them.
const queued = (operation: string, content?: string) =>
  JSON.stringify({ type: 'queue-operation', operation, timestamp, content })
const user = (text: string) =>
  JSON.stringify({ type: 'user', timestamp, message: { role: 'user', content: text } })
const said = (text: string) =>
  JSON.stringify({ type: 'assistant', message: { content: [{ type: 'text', text }] } })
const taken = (...prompts: string[]) => prompts.map((prompt) => ({ prompt, at }))
const read = (rows: string[]) => rows.flatMap((r, i) => rowOf(r, i) ?? [])
const left = (rows: string[], ...prompts: string[]) =>
  unreadIn(read(rows), taken(...prompts)).map((t) => t.prompt)

describe('a message Claude took in while it worked', () => {
  it('is unread from its queueing on until it was read', () => {
    expect(left([queued('enqueue', 'one')], 'one')).toEqual(['one'])
    // Read between two steps of the turn, or after the turn, or taken back with the Up key.
    expect(left([queued('enqueue', 'one'), queued('remove', 'one')], 'one')).toEqual([])
    expect(left([queued('enqueue', 'one'), queued('dequeue'), user('one')], 'one')).toEqual([])
    expect(left([queued('enqueue', 'one'), queued('popAll', 'one')], 'one')).toEqual([])
  })
  it('of several only those not read yet, in order, the same words counted singly', () => {
    const rows = ['one', 'two', 'two', 'three'].map((t) => queued('enqueue', t))
    const all = ['one', 'two', 'two', 'three']
    expect(left(rows, ...all)).toEqual(all)
    expect(left([...rows, user('one'), user('two')], ...all)).toEqual(['two', 'three'])
  })
  it('of another agent is read once its row shows it, with the words Claude puts around it', () => {
    const tag = (words: string) =>
      `<cross-session-message from-name="Maya">\n${words}\n</cross-session-message>`
    const peer = (words: string) =>
      JSON.stringify({
        ...JSON.parse(
          user(`Another Claude session sent a message:\n${tag(words)}\n\nThis came from`)
        ),
        isMeta: true,
        origin: { kind: 'peer' }
      })
    const rows = [queued('enqueue', tag('Paint it')), queued('enqueue', 'it')]
    expect(left(rows, tag('Paint it'), 'it')).toEqual([tag('Paint it'), 'it'])
    expect(left([...rows, peer('Paint it')], tag('Paint it'), 'it')).toEqual(['it'])
  })
  it('never counts without a word of it', () => {
    expect(left([], 'one')).toEqual([])
    expect(left([user('one')], 'one')).toEqual([])
  })
  it('says of a command whether it ran, waits in Claude’s own queue, or left no trace', () => {
    const local = (content: string) =>
      JSON.stringify({ type: 'system', subtype: 'local_command', timestamp, content })
    const says = (...rows: string[]) => commandIn(read(rows), 0)
    const name = '<command-name>/model</command-name>\n  <command-message>'
    expect(says(local(name))).toBe('ran')
    expect(says(user(name))).toBe('ran')
    expect(says(local('Unknown command: /modl'))).toBe('ran')
    // The row of an earlier one stands before the place where this one was typed.
    expect(commandIn(read([local(name)]), 1)).toBeUndefined()
    expect(commandIn(read([local(name), local(name)]), 1)).toBe('ran')
    // What waited already is taken first.
    const both = [queued('enqueue', 'one'), queued('enqueue', '/model x'), queued('dequeue')]
    expect(commandIn(read(both), 1)).toBe('waits')
    expect(commandIn(read([...both, queued('dequeue')]), 1)).toBeUndefined()
    expect(says(said(name), user(`look at ${name}`), queued('enqueue', 'one'))).toBeUndefined()
    const kept = [queued('enqueue', 'one'), queued('enqueue', '/memory')]
    expect(says(...kept)).toBe('waits')
    expect(says(...kept, queued('dequeue'))).toBe('waits')
    expect(says(...kept, queued('remove', 'one'))).toBe('waits')
    expect(says(...kept, queued('dequeue'), queued('dequeue'))).toBeUndefined()
    expect(says(...kept, queued('popAll', '/memory'))).toBe('ran')
    // The row of one says nothing of another that still waits, whichever was typed last.
    const memory = local('<command-name>/memory</command-name>')
    const two = [queued('enqueue', '/memory'), queued('enqueue', '/agents')]
    for (const from of [0, 1]) {
      const at = (...rows: string[]) => commandIn(read(rows), from)
      expect(at(...two, queued('dequeue'), memory)).toBe('waits')
      // The second is taken before the row of the first is written.
      const rows = [...two, queued('dequeue'), queued('dequeue'), memory]
      expect(at(...rows)).toBeUndefined()
      expect(at(...rows, local('<command-name>/agents</command-name>'))).toBe('ran')
    }
    // /compact opens no menu: what stands in the queue is as good as run, but not what waits before.
    expect(says(queued('enqueue', '/compact short'))).toBe('ran')
    expect(says(queued('enqueue', '/memory'), queued('enqueue', '/compact'))).toBe('waits')
  })
  it('a chat that was never written holds nothing', async () => {
    expect([await rowsFrom(join(dir, 'none'), 0), await lengthOf(join(dir, 'none'))]).toEqual([
      [],
      0
    ])
  })
  it('waits at the end of a turn until the last words of it are written', async () => {
    const path = join(dir, 'chat.jsonl')
    writeFileSync(path, `${queued('enqueue', 'one')}\n`)
    setTimeout(() => appendFileSync(path, `${user('one')}\n${said('Done.')}\n`), 150)
    expect(await stillUnread(() => rowsFrom(path, 0), taken('one'), 'Done.')).toEqual([])
    writeFileSync(path, `${queued('enqueue', 'one')}\n${said('Done.')}\n`)
    const read = vi.fn(() => rowsFrom(path, 0))
    expect(await stillUnread(read, taken('one'), 'Done.')).toHaveLength(1)
    expect(read).toHaveBeenCalledTimes(1)
    // Queued while the last words were already written.
    writeFileSync(path, `${said('Done.')}\n${queued('enqueue', 'one')}\n`)
    read.mockClear()
    expect(await stillUnread(read, taken('one'), 'Done.')).toHaveLength(1)
    expect(read).toHaveBeenCalledTimes(1)
  })
})
