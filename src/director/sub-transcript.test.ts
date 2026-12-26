import { mkdirSync, mkdtempSync, rmSync, writeFileSync, appendFileSync, symlinkSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { joined, knownTurns } from './sub-turns'
import type { Chat, SubPage, View } from './shared'
import type * as Sub from './sub-transcript'

const SESSION = '11111111-1111-4111-8111-111111111111'
const THREAD = '01a28577-0000-7000-8000-000000000001'
let home: string
let dir: string
let subPage: typeof Sub.subPage
beforeAll(async () => {
  home = mkdtempSync(join(tmpdir(), 'sub-page-'))
  process.env.DIRECTOR_MAP_ROOT ??= '/tmp/director-test/data'
  vi.stubEnv('DIRECTOR_MAP_TERMINAL_CLAUDE_CONFIG_DIR', join(home, '.claude'))
  vi.stubEnv('DIRECTOR_MAP_TERMINAL_CODEX_HOME', join(home, '.codex'))
  vi.stubEnv('CLAUDE_CONFIG_DIR', join(home, '.claude'))
  vi.stubEnv('CODEX_HOME', join(home, '.codex'))
  dir = join(home, '.claude/projects/demo')
  mkdirSync(join(dir, SESSION, 'subagents'), { recursive: true })
  writeFileSync(join(dir, `${SESSION}.jsonl`), '')
  ;({ subPage } = await import('./sub-transcript'))
})
afterAll(() => {
  vi.unstubAllEnvs()
  rmSync(home, { recursive: true, force: true })
})

const row = (type: string, content: unknown, extra: object = {}) =>
  `${JSON.stringify({ type, isSidechain: true, timestamp: '2026-12-19T18:00:00Z', message: { content }, ...extra })}\n`
const use = (id: string, command: string) =>
  row('assistant', [{ type: 'tool_use', id, name: 'Bash', input: { command } }])
const result = (id: string, content: unknown, failed = false) =>
  row('user', [{ type: 'tool_result', tool_use_id: id, content, is_error: failed }])
const file = (id: string) => join(dir, SESSION, 'subagents', `agent-${id}.jsonl`)
function chat(observed: string, agent: Chat['agent'] = 'claude') {
  const n = {
    id: 'n',
    parent: 'd',
    name: 'Check the links',
    agent,
    observed,
    helper: 'Provider',
    state: 'Working',
    start: Date.parse('2026-12-19T12:00:00'),
    transcript: { session: SESSION, path: join(dir, `${SESSION}.jsonl`) },
    messages: []
  } as unknown as Chat
  const view = { folder: '/x', board: { nodes: [{ id: 'd', name: 'Boss' }, n] } } as unknown as View
  return { n, view, read: (want = {}) => subPage(n, view, want) }
}
// A step by its command (its title is plain words), everything else by its text.
const shown = (p: SubPage, working = true) =>
  joined(p.parts, p.task, working).map((m) =>
    [m.from, m.command ?? m.text, m.result ?? ''].join('|')
  )

describe('the page of a sub agent', () => {
  it('shows its task, its steps with how they ended and its words, and leaves the rest out', async () => {
    writeFileSync(
      file('a1'),
      [
        row('user', 'Find every broken link.'),
        row('user', '<system-reminder>PRIVATE</system-reminder>', { isMeta: true }),
        row('assistant', [{ type: 'thinking', thinking: 'PRIVATE' }]),
        row('api-request-blob', 'PRIVATE'),
        use('t1', 'ls'),
        result('t1', [{ type: 'text', text: 'two files' }]),
        use('t2', 'false'),
        result('t2', 'broke', true),
        row('assistant', [{ type: 'text', text: 'Now the **footer**.' }]),
        use('t3', 'sleep 9'),
        row('assistant', [
          { type: 'tool_use', id: 't4', name: 'SubagentHandback', input: { message: 'All good.' } }
        ])
      ].join('')
    )
    const page = await chat('a1').read()
    expect(shown(page)).toEqual([
      'Boss|Find every broken link.|',
      'Check the links|ls|done',
      'Check the links|false|failed',
      'Check the links|Now the **footer**.|',
      'Check the links|sleep 9|running',
      'Check the links|All good.|'
    ])
    expect(joined(page.parts, page.task, true)[1].output).toBe('two files')
    expect(shown(page, false)[4]).toBe('Check the links|sleep 9|failed')
    expect(JSON.stringify(page)).not.toMatch(/PRIVATE/)
  })

  it('reads only what is new, and never loses a line that was still being written', async () => {
    const first = row('user', 'Do it') + use('t1', 'one')
    const late = result('t1', 'é ok') + row('assistant', [{ type: 'text', text: 'Fertig: é' }])
    const bytes = Buffer.from(late)
    const cut = bytes.length - 12
    writeFileSync(file('a2'), first + use('t2', 'two').slice(0, 30))
    const { read } = chat('a2')
    const page = await read()
    expect(page.after).toBe(Buffer.byteLength(first))
    writeFileSync(file('a2'), first)
    appendFileSync(file('a2'), bytes.subarray(0, cut))
    const more = await read({ after: page.after })
    appendFileSync(file('a2'), bytes.subarray(cut))
    const rest = await read({ after: more.after })
    expect((await read({ after: rest.after })).parts).toEqual([])
    const all = { ...page, parts: [...page.parts, ...more.parts, ...rest.parts] }
    expect(shown(all)).toEqual([
      'Boss|Do it|',
      'Check the links|one|done',
      'Check the links|Fertig: é|'
    ])
  })

  it('opens a long one at its end with the task first, and older parts join without a gap', async () => {
    const wide = 'x'.repeat(3000)
    let text = row('user', 'The long job')
    for (let i = 0; i < 450; i++) {
      text += row('assistant', [{ type: 'text', text: `${i} ${wide}` }])
    }
    writeFileSync(file('a3'), text)
    const { read } = chat('a3')
    const page = await read()
    expect([page.parts.length, page.task?.text]).toEqual([200, 'The long job'])
    let { parts, before } = page
    while (before) {
      const older = await read({ before })
      expect(older.parts.length).toBeLessThanOrEqual(200)
      parts = [...older.parts, ...parts]
      before = older.before
    }
    const turns = joined(parts, page.task, true)
    expect(turns.map((m) => m.text.split(' ')[0])).toEqual([
      'The',
      ...Array.from({ length: 450 }, (_, i) => String(i))
    ])
    expect(new Set(turns.map((m) => m.key)).size).toBe(451)
  })

  it('never reads outside the program’s own folder, and says nothing is readable', async () => {
    writeFileSync(join(home, 'secret.jsonl'), row('user', 'PRIVATE'))
    symlinkSync(join(home, 'secret.jsonl'), file('link'))
    for (const id of ['link', '../../x', 'none', '']) {
      expect(await chat(id).read()).toEqual({ parts: [], before: 0 })
    }
  })

  it('uses only the first line of a missing Claude assignment inside the session', async () => {
    const { subIdentity } = await import('./sub-identity')
    writeFileSync(file('late'), row('user', 'Check the index\nMore private information'))
    const frame = { agent_id: 'late', session_id: SESSION, hook_event_name: 'PreToolUse' }
    const { n } = chat('late')
    expect(await subIdentity(n, '/', frame)).toEqual({ task: 'Check the index', parent: '' })
    expect(await subIdentity(n, '/', { ...frame, agent_id: '../late' })).toBeUndefined()
  })

  it('gets the Codex task and parent only from the matching child header', async () => {
    const { subIdentity } = await import('./sub-identity')
    const dir = join(home, '.codex/sessions')
    mkdirSync(dir, { recursive: true })
    const path = join(dir, `rollout-test-${THREAD}.jsonl`)
    const frame = {
      agent_id: THREAD,
      session_id: SESSION,
      hook_event_name: 'SubagentStart',
      transcript_path: path
    }
    const write = (id: string) =>
      writeFileSync(
        path,
        `${JSON.stringify({
          type: 'session_meta',
          payload: {
            id,
            source: {
              subagent: {
                thread_spawn: { agent_path: '/root/tasks/compare_costs', parent_thread_id: SESSION }
              }
            }
          }
        })}\n`
      )
    write(SESSION)
    expect(await subIdentity(chat(THREAD, 'codex').n, '/', frame)).toBeUndefined()
    write(THREAD)
    expect(await subIdentity(chat(THREAD, 'codex').n, '/', frame)).toEqual({
      task: 'compare_costs',
      parent: SESSION
    })
  })
  it('reads what a Codex sub agent did itself, not the conversation it was made from', async () => {
    const day = join(home, '.codex/sessions/2026/12/19')
    mkdirSync(day, { recursive: true })
    const line = (ordinal: number, type: string, payload: object) =>
      `${JSON.stringify({ timestamp: '2026-12-19T18:00:00Z', ordinal, type, payload })}\n`
    const says = (text: string) => ({
      type: 'message',
      role: 'assistant',
      content: [{ type: 'output_text', text }]
    })
    const item = (i: object) => ({ type: 'item_completed', started_at_ms: 1, item: i })
    writeFileSync(
      join(day, `rollout-2026-12-19T12-00-00-${THREAD}.jsonl`),
      line(0, 'session_meta', { id: THREAD, subagent_history_start_ordinal: 5 }) +
        line(2, 'response_item', says('PRIVATE')) +
        line(
          6,
          'event_msg',
          item({
            type: 'CommandExecution',
            status: 'failed',
            command: ['bash', '-lc', 'make'],
            parsed_cmd: [{ cmd: 'make' }],
            aggregated_output: 'no rule'
          })
        ) +
        line(7, 'response_item', says('It does not build.'))
    )
    const page = await chat(THREAD, 'codex').read()
    expect(shown(page)).toEqual([
      'Boss|Check the links|',
      'Check the links|make|failed',
      'Check the links|It does not build.|'
    ])
    expect(JSON.stringify(page)).not.toMatch(/PRIVATE/)
  })

  it('with nothing to read shows the task and the steps the app saw', () => {
    const { n } = chat('none')
    n.steps = ['Read a file', 'Run the tests']
    const turns = (state: string) =>
      knownTurns({ ...n, state } as Chat, 'Boss').map((m) => [m.from, m.text, m.result])
    expect(turns('Working')).toEqual([
      ['Boss', 'Check the links', undefined],
      ['Check the links', 'Read a file', 'done'],
      ['Check the links', 'Run the tests', 'running']
    ])
    expect(turns('Done').at(-1)?.[2]).toBe('done')
  })
})
