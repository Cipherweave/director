import { execFileSync, spawn } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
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
  it.for(['exit', 'invalid reply'])(
    'observes events once and waits for both programs’ Stop decisions after %s',
    { timeout: 60000 },
    async (failure, { onTestFinished }) => {
      const dir = mkdtempSync(join(tmpdir(), 'director-hook-relay-'))
      onTestFinished(() => rmSync(dir, { recursive: true, force: true }))
      const exe = join(dir, 'bin', 'director')
      execFileSync(go!, ['build', '-buildvcs=false', '-o', exe, '.'], {
        cwd: resolve(__dirname, '../../config/agent-map/host'),
        env: { ...process.env, CGO_ENABLED: '0' }
      })
      const count = join(dir, 'launches')
      const host = join(dir, 'director.exe')
      const badReply = failure === 'invalid reply' ? "printf 'bad protocol\\n'; " : ''
      writeFileSync(
        host,
        `#!/bin/sh\nif [ "$1" = --keeper-folder-proxy ]; then ${badReply}exit 0; fi\necho x >> '${count}'\n`,
        { mode: 0o755 }
      )
      const programs = join(dir, 'programs')
      execFileSync('mkdir', [programs])
      const hook = JSON.stringify({
        session_id: session,
        hook_event_name: 'UserPromptSubmit',
        prompt: 'hi'
      })
      const codexHook = JSON.stringify({
        session_id: session,
        hook_event_name: 'PostToolUse',
        turn_id: 'turn-1'
      })
      const stopHook = JSON.stringify({
        session_id: session,
        hook_event_name: 'Stop',
        background_tasks: [{ type: 'shell', command: 'never relayed' }]
      })
      const codexStop = JSON.stringify({
        session_id: session,
        hook_event_name: 'Stop',
        turn_id: 'turn-2'
      })
      const quietStop = JSON.stringify({
        session_id: session,
        hook_event_name: 'Stop',
        turn_id: 'quiet'
      })
      const n = 25
      writeFileSync(
        join(programs, 'claude'),
        `#!/bin/sh\ni=0\nwhile [ $i -lt ${n} ]; do printf '%s' '${hook}' | director --director-hook; i=$((i+1)); done\nprintf '%s' '${hook}' | director --director-hook rows\nprintf '%s' '${codexHook}' | director --director-hook\nprintf '%s' '${stopHook}' | director --director-hook finish\nprintf '%s' '${codexStop}' | director --director-hook\nquiet=$(printf '%s' '${quietStop}' | director --director-hook)\nif [ "$?" = 0 ] && [ -z "$quiet" ]; then echo QUIET; fi\necho ALLDONE\nsleep 0.3\n`,
        { mode: 0o755 }
      )
      const child = spawn(exe, ['--host', '--manual', 'interactive', 'guest', 'claude'], {
        env: {
          PATH: `${programs}:/usr/bin:/bin`,
          HOME: dir,
          XDG_CACHE_HOME: dir,
          XDG_RUNTIME_DIR: dir,
          DIRECTOR_FOLDER: dir,
          DIRECTOR_SOCKET: join(dir, 'none.sock'),
          DIRECTOR_CALLER: 'program-token',
          DIRECTOR_WINDOWS: host,
          DIRECTOR_HOOK_RELAY: '1'
        },
        stdio: 'pipe',
        timeout: 12000
      })
      child.stdin.on('error', () => {})
      child.stdin.write(`${JSON.stringify({ Rows: 24, Cols: 200 })}\n`)
      const callers = new Set<string | undefined>()
      let calls = 0
      let unchecked = false
      const rowFrames: unknown[] = []
      const stopFrames: unknown[] = []
      createInterface({ input: child.stderr }).on('line', (line) => {
        unchecked ||= line.includes('Started without a memory check: Windows cannot be asked')
        relayLine(
          line,
          'program-token',
          (reply) => {
            child.stdin.write(reply)
          },
          async (args, caller) => {
            if (args[2] === 'rows') {
              rowFrames.push(JSON.parse(args[1]))
              return 'checklist test note'
            }
            if (args[2] === 'finish') {
              stopFrames.push(JSON.parse(args[1]))
              if (JSON.parse(args[1]).turn_id === 'quiet') return undefined
              await new Promise((done) => setTimeout(done, 225))
              return 'checklist work left'
            }
            calls++
            callers.add(caller)
            expect(JSON.parse(args[1]).prompt).toBe('hi')
            return { hookSpecificOutput: { additionalContext: `context ${calls}` } }
          }
        )
      })
      let out = ''
      child.stdout.on('data', (d) => (out += d))
      await new Promise((done) => child.once('close', done))
      if (/microsoft/i.test(readFileSync('/proc/sys/kernel/osrelease', 'utf8'))) {
        expect(unchecked).toBe(true)
      }
      expect(out).toContain('ALLDONE')
      expect(out).toContain('QUIET')
      expect(out.match(/"additionalContext":"checklist test note"/g)).toHaveLength(2)
      expect(rowFrames).toEqual([
        { hook_event_name: 'UserPromptSubmit', session_id: session, prompt: 'hi' },
        expect.objectContaining({
          hook_event_name: 'PostToolUse',
          session_id: session,
          turn_id: 'turn-1'
        })
      ])
      expect(out.match(/"decision":"block","reason":"checklist work left"/g)).toHaveLength(2)
      expect(stopFrames).toEqual([
        expect.objectContaining({ hook_event_name: 'Stop', background_count: 1 }),
        expect.objectContaining({ hook_event_name: 'Stop', turn_id: 'turn-2' }),
        expect.objectContaining({ hook_event_name: 'Stop', turn_id: 'quiet' })
      ])
      expect(JSON.stringify(stopFrames)).not.toContain('never relayed')
      expect(calls).toBe(n)
      expect([...callers]).toEqual(['program-token'])
      expect(existsSync(count) ? readFileSync(count, 'utf8') : '').toBe('')
    }
  )
})
