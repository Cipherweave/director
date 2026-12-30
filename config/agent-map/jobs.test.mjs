// A session's own process owner must list a worker that detached from the program, the map must
// show it as one row with its model and its last output line, and the row must go when it ends.
// Usage: node config/agent-map/jobs.test.mjs <path to the Linux or Mac director helper>
import { build } from 'esbuild'
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { chmodSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { createInterface } from 'node:readline'
import { createServer } from 'node:net'
import { once } from 'node:events'
import { createRequire } from 'node:module'
import { setTimeout as wait } from 'node:timers/promises'
import { testFolder } from './test-folder.mjs'

const helper = process.argv[2]
assert.ok(helper, 'Give the path of the Linux helper.')
const dir = testFolder('director-jobs-')
const outfile = join(dir, 'observed-jobs.cjs')
await build({
  bundle: true,
  platform: 'node',
  entryPoints: ['src/director/observed-jobs.ts'],
  outfile
})
const { jobs } = createRequire(import.meta.url)(outfile)

// What a tool hook carries to the app: enough to name a step and show its own command and
// output (capped), never a prompt, and nothing of a sub agent's command or output.
{
  const path = join(dir, 'hook.sock')
  async function send(frame) {
    let seen
    const server = createServer((socket) => {
      const lines = createInterface({ input: socket })
      // The hook only reports and may be gone before the answer, as the app expects (commands.ts).
      for (const end of [socket, lines]) {
        end.on('error', () => undefined)
      }
      lines.once('line', (line) => {
        seen = JSON.parse(JSON.parse(line).args[1])
        socket.end('{"Ok":true,"Result":null}\n')
      })
    }).listen(path)
    await once(server, 'listening')
    const hook = spawn(helper, ['--director-hook'], {
      env: { ...process.env, DIRECTOR_SOCKET: path, DIRECTOR_WINDOWS: '' },
      stdio: ['pipe', 'ignore', 'inherit']
    })
    hook.stdin.end(JSON.stringify({ session_id: '0f0f0f0f-0000-4000-8000-000000000000', ...frame }))
    await once(hook, 'exit')
    // It does not wait for an answer: its report may be read only after its end.
    for (const end = Date.now() + 30000; !seen && Date.now() < end;) {
      await wait(20)
    }
    server.close()
    await once(server, 'close')
    return seen
  }
  let seen = await send({
    hook_event_name: 'PreToolUse',
    tool_name: 'Agent',
    tool_use_id: 't1',
    tool_input: {
      description: 'Fix the footer',
      subagent_type: 'general-purpose',
      model: 'sonnet',
      run_in_background: true,
      prompt: 'A long private prompt'
    }
  })
  assert.deepEqual(seen.tool_input, {
    description: 'Fix the footer',
    subagent_type: 'general-purpose',
    model: 'sonnet',
    run_in_background: true
  })
  const long = 'é'.repeat(1500)
  seen = await send({
    hook_event_name: 'PreToolUse',
    tool_name: 'Bash',
    tool_use_id: 't2',
    tool_input: { description: 'Run the tests', command: `npm test ${long}` }
  })
  assert.equal(seen.tool_input.description, 'Run the tests')
  assert.ok(seen.tool_input.command.startsWith('npm test é'))
  assert.ok(Buffer.byteLength(seen.tool_input.command) <= 2000, 'the command is capped')
  assert.ok(!seen.tool_input.command.includes('\ufffd'), 'no character is cut in half')
  seen = await send({
    hook_event_name: 'PostToolUse',
    tool_name: 'Bash',
    tool_use_id: 't2',
    tool_input: { command: 'npm test' },
    tool_response: { stdout: `${'x'.repeat(9000)}\nall passed`, stderr: 'one warning' }
  })
  assert.ok(seen.tool_output.endsWith('all passed\none warning'))
  assert.ok(Buffer.byteLength(seen.tool_output) <= 4000, 'the output is capped')
  seen = await send({
    hook_event_name: 'PostToolUse',
    agent_id: 'a1',
    tool_name: 'Bash',
    tool_use_id: 't3',
    tool_input: { description: 'Inside a helper', command: 'export TOKEN=private' },
    tool_response: { stdout: 'private' }
  })
  assert.deepEqual(seen.tool_input, { description: 'Inside a helper' })
  assert.equal(seen.tool_output, undefined)
  seen = await send({
    hook_event_name: 'StopFailure',
    error: 'rate_limit',
    last_assistant_message: "You've hit your limit"
  })
  assert.deepEqual(
    [seen.error, seen.last_assistant_message],
    ['rate_limit', "You've hit your limit"]
  )
  seen = await send({ hook_event_name: 'PostToolUseFailure', error: 'private words of a tool' })
  assert.equal(seen.error, undefined)
  console.log(
    "Tool hook: step names, the session's own command and output capped, no prompt, nothing of a sub agent."
  )
}

// A stand in for the worker program: says one line, works for a while, ends.
const mac = process.platform === 'darwin'
writeFileSync(
  join(dir, 'codex'),
  mac
    ? `#!${process.execPath}\nconsole.log('Reading the brief'); setTimeout(() => {}, 6000)\n`
    : '#!/bin/bash\necho "Reading the brief"\nsleep 6\n'
)
chmodSync(join(dir, 'codex'), 0o755)
// macOS has no setsid command.
const detach = mac ? `/usr/bin/perl -MPOSIX -e 'POSIX::setsid(); exec @ARGV or die'` : 'setsid'
// A stand in for the program: starts the worker detached (as a launcher does), keeps one
// long lived child of its own (as it keeps its servers), and stays open.
writeFileSync(
  join(dir, 'program.sh'),
  `cd ${JSON.stringify(dir)}
( ${detach} ./codex exec -m gpt-6.2-sol "Do the job." > worker.log 2>&1 & )
sleep 40 &
sleep 40
`
)
const child = spawn(helper, ['--host', 'session', '/bin/bash', join(dir, 'program.sh')], {
  env: { ...process.env, DIRECTOR_CALLER: 'jobs-test' },
  stdio: ['pipe', 'ignore', 'pipe']
})
const follow = jobs()
const frames = []
let lists = 0
createInterface({ input: child.stderr }).on('line', (line) => {
  let report
  try {
    report = JSON.parse(line)
  } catch {
    return
  }
  if (Array.isArray(report?.jobs)) {
    lists++
    frames.push(...follow(report.jobs, Date.now(), true))
  }
})
try {
  const there = async (what) => {
    for (const end = Date.now() + 40000; !frames.some(what) && Date.now() < end;) {
      await wait(50)
    }
  }
  await there((f) => f.summary === 'Reading the brief')
  const started = frames.find((f) => f.subtype === 'task_started')
  assert.ok(started, 'the detached worker appears')
  assert.equal(started.description, 'Do the job.', 'its row says what it is about')
  assert.equal(started.agent, 'codex')
  assert.equal(started.model, 'gpt-6.2-sol')
  assert.equal(frames.filter((f) => f.subtype === 'task_started').length, 1, 'one row only')
  assert.ok(
    frames.some((f) => f.summary === 'Reading the brief'),
    'its last output line is shown'
  )
  assert.ok(!frames.some((f) => /sleep/.test(f.description)), 'what the program keeps is no row')
  await there((f) => f.subtype === 'task_notification')
  const ended = frames.find((f) => f.subtype === 'task_notification')
  assert.equal(ended?.status, 'completed', 'the row leaves when the process ends')
  assert.equal(ended.task_id, started.task_id)
  console.log(`Detached worker shown, followed and removed. ${lists} process lists read.`)
} finally {
  child.stdin.end()
  await Promise.race([new Promise((r) => child.once('exit', r)), wait(5000)])
  child.kill('SIGKILL')
}
