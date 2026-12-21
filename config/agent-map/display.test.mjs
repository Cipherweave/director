// The helper passes the lines of an answer on while Claude writes it, and never holds the terminal up.
// Usage: node config/agent-map/display.test.mjs <path to the Linux director helper>
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { chmodSync, existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as wait } from 'node:timers/promises'

const helper = process.argv[2]
assert.ok(helper, 'Give the path of the Linux helper.')
const dir = mkdtempSync(join(tmpdir(), 'director-display-'))
const path = join(dir, 'director.sock')
const got = []
// An app that takes everything in and never answers.
const server = createServer((socket) => {
  let text = ''
  socket.setEncoding('utf8').on('data', (d) => (text += d))
  socket.on('end', () => got.push(text)).on('error', () => {})
})
await new Promise((r) => server.listen(path, r))
const frame = (extra = {}) => ({
  session_id: '0f0f0f0f-0000-4000-8000-000000000000',
  hook_event_name: 'MessageDisplay',
  turn_id: 'turn',
  message_id: 'message',
  index: 0,
  final: false,
  delta: 'One line\n',
  cwd: '/private/folder',
  ...extra
})
async function run(input, env = {}, args = ['--director-hook', 'display']) {
  const began = performance.now()
  const child = spawn(helper, args, {
    env: { PATH: process.env.PATH, DIRECTOR_SOCKET: path, DIRECTOR_CALLER: 'token', ...env },
    stdio: ['pipe', 'pipe', 'pipe']
  })
  let said = ''
  child.stdout.on('data', (d) => (said += d))
  child.stderr.on('data', (d) => (said += d))
  child.stdin.on('error', () => {})
  child.stdin.end(typeof input === 'string' ? input : JSON.stringify(input))
  const code = await new Promise((r) => child.once('close', r))
  return { code, said, ms: performance.now() - began }
}
const last = async (count) => {
  for (let i = 0; got.length < count && i < 100; i++) {
    await wait(20)
  }
  assert.equal(got.length, count)
  const sent = JSON.parse(got.at(-1))
  return { ...sent, event: JSON.parse(sent.args[1]) }
}
const quiet = { code: 0, said: '' }
const check = (r, what) => assert.deepEqual({ code: r.code, said: r.said }, quiet, what)
try {
  const first = await run(frame())
  check(first, 'says nothing')
  assert.ok(first.ms < 250, `waited for an app that does not answer: ${first.ms} ms`)
  const sent = await last(1)
  assert.equal(sent.caller, 'token')
  const { cwd: _cwd, ...known } = frame()
  assert.deepEqual(sent.event, known, 'only what Chat needs, nothing of the folder')

  check(await run(frame({ delta: '<"\\é'.repeat(20000), index: 1 })), 'a huge line')
  const huge = await last(2)
  assert.ok(Buffer.byteLength(got.at(-1)) <= 60001, 'within what the app reads')
  assert.equal(huge.event.cut, true)
  assert.ok('<"\\é'.repeat(20000).startsWith(huge.event.delta) && huge.event.delta.length > 500)

  check(await run('not json'), 'broken input')
  check(await run(frame({ hook_event_name: 'Stop' })), 'another event')
  check(await run(frame(), { DIRECTOR_SOCKET: join(dir, 'gone.sock') }), 'the app is closed')
  await wait(100)
  assert.equal(got.length, 2, 'none of these reaches the app')

  // In Ubuntu on Windows the Windows helper carries it over: a slow one is not waited for.
  const slow = join(dir, 'windows-helper')
  const out = join(dir, 'out')
  writeFileSync(
    slow,
    `#!/bin/sh\nsleep 0.6\ncat > "${out}.part"\necho "$*" > "${out}.args"\nmv "${out}.part" "${out}"\n`
  )
  chmodSync(slow, 0o700)
  const relayed = await run(frame({ delta: 'Über\n' }), { DIRECTOR_WINDOWS: slow })
  check(relayed, 'the relay')
  assert.ok(relayed.ms < 250, `waited for the Windows helper: ${relayed.ms} ms`)
  for (let i = 0; !existsSync(out) && i < 150; i++) {
    await wait(20)
  }
  assert.deepEqual(JSON.parse(readFileSync(out, 'utf8')), { ...known, delta: 'Über\n' })
  assert.equal(readFileSync(`${out}.args`, 'utf8').trim(), '--director-hook display')

  const times = []
  for (let i = 0; i < 40; i++) {
    times.push((await run(frame({ index: i }))).ms)
  }
  times.sort((a, b) => a - b)
  console.log(
    `display helper: ${times[20].toFixed(1)} ms (middle), ${times[37].toFixed(1)} ms (worst of 20)`
  )
  console.log('display helper ok')
} finally {
  server.close()
}
