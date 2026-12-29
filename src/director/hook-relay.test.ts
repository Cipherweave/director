import { execFileSync, spawn } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { createInterface } from 'node:readline'
import { describe, expect, it } from 'vitest'
import { relayLine, type Execute } from './hook-relay'

const session = '0f0f0f0f-0000-4000-8000-000000000000'

describe('relayLine', () => {
  it('leaves other lines of the owner alone', () => {
    const write = () => expect.fail('no answer for a status line')
    expect(relayLine('{"tasks":1,"jobs":[]}', 't', write, async () => 1)).toBe(false)
    expect(relayLine('helper: connect (2)', 't', write, async () => 1)).toBe(false)
  })

  it('runs the call with the program token and answers with its id', async () => {
    const seen: unknown[] = []
    const execute: Execute = async (args, caller) => {
      seen.push([args, caller])
      return { hookSpecificOutput: { additionalContext: 'note' } }
    }
    const written = new Promise<string>((done) =>
      relayLine(JSON.stringify({ call: { id: 7, args: ['team'] } }), 'token', done, execute)
    )
    expect(JSON.parse(await written)).toEqual({
      reply: { id: 7, ok: true, result: { hookSpecificOutput: { additionalContext: 'note' } } }
    })
    expect(seen).toEqual([[['team'], 'token']])
  })

  it('answers a failure and bad arguments with an error, and never throws', async () => {
    const answer = (line: string, execute: Execute) =>
      new Promise<{ reply: { id: number; ok: boolean; error?: string } }>((done) =>
        relayLine(line, 't', (text) => done(JSON.parse(text)), execute)
      )
    const failed = await answer('{"call":{"id":1,"args":["x"]}}', async () => {
      throw new Error('Session ended.')
    })
    expect(failed.reply).toEqual({ id: 1, ok: false, error: 'Error: Session ended.' })
    const bad = await answer('{"call":{"id":2,"args":[3]}}', async () => 1)
    expect(bad.reply.ok).toBe(false)
    expect(
      relayLine(
        '{"call": not json',
        't',
        () => expect.fail('no id'),
        async () => 1
      )
    ).toBe(true)
  })

  it('looks at what a hook saw and writes nothing back, whatever comes of it', async () => {
    const seen: string[][] = []
    const line = '{"call":{"id":0,"args":["--director-hook","{}"]}}'
    const write = () => expect.fail('a hook gets no answer')
    for (const handler of [
      async (args: string[]) => (seen.push(args), { hookSpecificOutput: {} }),
      async () => Promise.reject(new Error('gone'))
    ]) {
      expect(relayLine(line, 't', write, handler)).toBe(true)
    }
    // Nothing else may use the way without an answer.
    relayLine('{"call":{"id":0,"args":["worker-start"]}}', 't', write, async (a) => seen.push(a))
    await new Promise((done) => setTimeout(done, 20))
    expect(seen).toEqual([['--director-hook', '{}']])
  })
})

// The Go owner and this side together, framed exactly as program.ts reads them.
const go = [process.env.GO, join(homedir(), '.cache/director-go/go/bin/go')].find(
  (p) => p && existsSync(p)
)
describe.skipIf(!go || process.platform !== 'linux')('with the Linux owner', () => {
  it('hooks print nothing, reach the app each once and start no Windows program', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'director-hook-relay-'))
    const exe = join(dir, 'bin', 'director')
    execFileSync(go!, ['build', '-buildvcs=false', '-o', exe, '.'], {
      cwd: resolve(__dirname, '../../config/agent-map/host'),
      env: { ...process.env, CGO_ENABLED: '0' }
    })
    const count = join(dir, 'launches')
    const host = join(dir, 'director.exe')
    writeFileSync(host, `#!/bin/sh\necho x >> '${count}'\n`, { mode: 0o755 })
    const programs = join(dir, 'programs')
    execFileSync('mkdir', [programs])
    const hook = JSON.stringify({
      session_id: session,
      hook_event_name: 'UserPromptSubmit',
      prompt: 'hi'
    })
    const n = 25
    writeFileSync(
      join(programs, 'claude'),
      `#!/bin/sh\ni=0\nwhile [ $i -lt ${n} ]; do printf '%s' '${hook}' | director --director-hook; i=$((i+1)); done\necho ALLDONE\nsleep 0.3\n`,
      { mode: 0o755 }
    )
    const child = spawn(exe, ['--host', 'interactive', 'guest', 'claude'], {
      env: {
        PATH: `${programs}:/usr/bin:/bin`,
        HOME: dir,
        XDG_RUNTIME_DIR: dir,
        DIRECTOR_FOLDER: dir,
        DIRECTOR_SOCKET: join(dir, 'none.sock'),
        DIRECTOR_CALLER: 'program-token',
        DIRECTOR_WINDOWS: host,
        DIRECTOR_HOOK_RELAY: '1'
      },
      stdio: 'pipe'
    })
    child.stdin.write(`${JSON.stringify({ Rows: 24, Cols: 200 })}\n`)
    const callers = new Set<string | undefined>()
    let calls = 0
    createInterface({ input: child.stderr }).on('line', (line) =>
      relayLine(
        line,
        'program-token',
        () => expect.fail('a hook gets no answer'),
        async (args, caller) => {
          calls++
          callers.add(caller)
          expect(JSON.parse(args[1]).prompt).toBe('hi')
          return { hookSpecificOutput: { additionalContext: `context ${calls}` } }
        }
      )
    )
    let out = ''
    child.stdout.on('data', (d) => (out += d))
    await new Promise((done) => child.once('close', done))
    expect(out).toContain('ALLDONE')
    expect(out).not.toMatch(/additionalContext|hookSpecific|\{/)
    expect(calls).toBe(n)
    expect([...callers]).toEqual(['program-token'])
    expect(existsSync(count) ? readFileSync(count, 'utf8') : '').toBe('')
  }, 60000)
})
