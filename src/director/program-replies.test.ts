import { mkdtempSync, appendFileSync, mkdirSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { beforeAll, describe, expect, it, vi } from 'vitest'
import type * as Replies from './program-replies'
import type { Chat } from './shared'

let pieces: typeof Replies.pieces, replies: typeof Replies.replies
beforeAll(async () => {
  process.env.DIRECTOR_MAP_ROOT ??= '/tmp/director-test/data'
  ;({ pieces, replies } = await import('./program-replies'))
})

const sid = '0f0f0f0f-0000-4000-8000-000000000000'
const user = (text: string, extra = {}) =>
  JSON.stringify({ sessionId: sid, type: 'user', message: { content: text }, ...extra })
const said = (content: unknown[], extra = {}) =>
  JSON.stringify({ sessionId: sid, type: 'assistant', message: { content }, ...extra })
const text = (t: string) => ({ type: 'text', text: t })
const use = (id: string) => ({ type: 'tool_use', id, name: 'Bash', input: { command: 'secret' } })

describe('the sentences between steps', () => {
  it('takes only this turn, only text, nothing from a side conversation or another session', () => {
    const state = { matched: false }
    const rows = [
      user('earlier question'),
      said([text('An earlier answer.')]),
      user('Fix the footer'),
      said([{ type: 'thinking', thinking: 'private reasoning' }]),
      said([text('Looking at the footer first.'), use('t1')]),
      JSON.stringify({
        sessionId: sid,
        type: 'user',
        message: { content: [{ type: 'tool_result', tool_use_id: 't1', content: 'output' }] }
      }),
      said([text('A helper says this.')], { isSidechain: true }),
      said([text('Another session.')], { sessionId: 'other' }),
      user('<system-reminder>note</system-reminder>', { isMeta: true }),
      said([text('Found it.')])
    ]
    expect(pieces(rows, state, sid, ['Fix the footer'])).toEqual([
      { text: 'Looking at the footer first.', beforeTool: 't1' },
      { text: 'Found it.' }
    ])
  })
  it('gives each piece once and in order across tool signals, and leaves them out of the end', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'replies-'))
    const projects = join(dir, '.claude', 'projects', 'demo')
    mkdirSync(projects, { recursive: true })
    const file = join(projects, `${sid}.jsonl`)
    writeFileSync(file, `${user('old')}\n${said([text('Old answer.')])}\n`)
    vi.stubEnv('DIRECTOR_MAP_TERMINAL_CLAUDE_CONFIG_DIR', join(dir, '.claude'))
    vi.stubEnv('CLAUDE_CONFIG_DIR', join(dir, '.claude'))
    const node = { agent: 'claude', transcriptCursor: undefined } as unknown as Chat
    const r = replies(node, dir)
    const hook = { hook_event_name: 'PreToolUse', session_id: sid, transcript_path: file }
    r.start(['Fix it'], sid)
    appendFileSync(
      file,
      `${user('Fix it')}\n${said([text('First I look.')])}\n${said([use('t1')])}\n`
    )
    expect(await r.read(hook)).toEqual([{ text: 'First I look.', beforeTool: 't1' }])
    expect(await r.read(hook)).toEqual([])
    // A row still being written waits for the next signal.
    appendFileSync(file, `${said([text('Now the fix.')])}\n${said([text('Half')]).slice(0, 20)}`)
    expect(await r.read(hook)).toEqual([{ text: 'Now the fix.' }])
    const end = [
      { text: 'First I look.', beforeTool: 't1' },
      { text: 'Now the fix.' },
      { text: 'Done.' }
    ]
    expect(r.rest(end)).toEqual([{ text: 'Done.' }])
    vi.unstubAllEnvs()
  })
})
