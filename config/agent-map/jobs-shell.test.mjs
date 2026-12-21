// A tool's shell left running a command (the program's own wrapper in front, the real helper
// listing it) must show as one row named by the agent's own call, and leave when it ends.
// Usage: node config/agent-map/jobs-shell.test.mjs <path to the Linux director helper>
import { build } from 'esbuild'
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { mkdtempSync, writeFileSync, chmodSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createInterface } from 'node:readline'
import { createRequire } from 'node:module'
import { setTimeout as wait } from 'node:timers/promises'

const helper = process.argv[2]
assert.ok(helper, 'Give the path of the Linux helper.')
const dir = mkdtempSync(join(tmpdir(), 'director-jobs-shell-'))
const load = async (name) => {
  const outfile = join(dir, `${name}.cjs`)
  await build({ bundle: true, platform: 'node', entryPoints: [`src/director/${name}.ts`], outfile })
  return createRequire(import.meta.url)(outfile)
}
const { jobs } = await load('observed-jobs')
const { calls } = await load('calls')

const command = `cd ${dir} && nohup bash p5b.sh > p5b.out 2>&1 & echo started`
writeFileSync(join(dir, 'p5b.sh'), 'sleep 30\n')
chmodSync(join(dir, 'p5b.sh'), 0o700)
// The wrapper of the real program: far longer than what the helper keeps of one argument.
const wrapper =
  `source /home/u/.claude/shell-snapshots/snapshot-bash-x.sh 2>/dev/null || true && ` +
  `export CODEX_COMPANION_SESSION_ID='00000000-0000-4000-8000-000000000000' ` +
  `CODEX_COMPANION_TRANSCRIPT_PATH='/home/u/.claude/projects/-home-u-Code/00000000-0000-4000-8000-000000000000.jsonl' ` +
  `CLAUDE_PLUGIN_DATA='/home/u/.claude/plugins/data/example-plugin' && ` +
  `{ \\builtin test -x /bin/sh && \\builtin export PATH=/home/u/.claude/guard/00000000000000000000000000000000:$PATH; } 2>/dev/null || : && ` +
  `eval '${command}' < /dev/null && pwd -P >| ${dir}/cwd && wait`
assert.ok(wrapper.length > 480, 'the wrapper is longer than the helper keeps')
writeFileSync(join(dir, 'wrapper.sh'), wrapper)
writeFileSync(
  join(dir, 'program.sh'),
  `cd ${JSON.stringify(dir)}\n( /bin/bash -c "$(cat wrapper.sh)" > /dev/null 2>&1 & )\nsleep 40\n`
)
const known = calls()
known.note({
  session_id: 's',
  hook_event_name: 'PreToolUse',
  tool_name: 'Bash',
  tool_use_id: 'x1',
  tool_input: { command, description: 'Own test run' }
})
const child = spawn(helper, ['--host', 'session', '/bin/bash', join(dir, 'program.sh')], {
  stdio: ['pipe', 'ignore', 'pipe']
})
const follow = jobs(known)
const frames = []
createInterface({ input: child.stderr }).on('line', (line) => {
  try {
    const report = JSON.parse(line)
    if (Array.isArray(report?.jobs)) {
      frames.push(...follow(report.jobs, Date.now(), true))
    }
  } catch {}
})
// The app itself looks again every two seconds, with the last list.
const again = setInterval(() => frames.push(...follow(undefined, Date.now(), true)), 500)
try {
  await wait(9000)
  const rows = frames.filter((f) => f.subtype === 'task_started')
  assert.deepEqual(
    rows.map((f) => f.description),
    ['Own test run'],
    'the command the tool shell left running is one row, named by the call'
  )
  console.log('Tool shell with a long wrapper shown as one row.')
} finally {
  clearInterval(again)
  child.stdin.end()
  await Promise.race([new Promise((r) => child.once('exit', r)), wait(5000)])
  child.kill('SIGKILL')
}
