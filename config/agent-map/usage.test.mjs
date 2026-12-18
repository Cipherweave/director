import { build } from 'esbuild'
import assert from 'node:assert/strict'
import { readFileSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createRequire } from 'node:module'

const dir = mkdtempSync(join(tmpdir(), 'director-usage-'))
const require = createRequire(import.meta.url)
process.env.ORCA_MAP_ROOT = dir
await build({
  bundle: true,
  platform: 'node',
  entryPoints: [
    'src/director/usage-screen.ts',
    'src/director/limits.ts',
    'src/main/memory/map-limits.ts'
  ],
  outdir: dir,
  outExtension: { '.js': '.cjs' }
})
const { usageScreen, parseUsage, idlePrompt } = require(join(dir, 'director/usage-screen.cjs'))
const { claudeUsage, quotaReader } = require(join(dir, 'director/limits.cjs'))
const { limitsReader } = require(join(dir, 'main/memory/map-limits.cjs'))
const now = Date.parse('2025-12-17T20:00Z')
const captured = process.argv[2] && readFileSync(process.argv[2])
if (captured) {
  const screen = usageScreen()
  let best = []
  let idle = false
  for (let offset = 0; offset < captured.length; offset += 37) {
    await new Promise((done) => screen.feed(captured.subarray(offset, offset + 37), done))
    const text = screen.text()
    idle ||= idlePrompt(text)
    const rows = parseUsage(text, now)
    if (rows.length === 2 && rows.every((w) => w.resetsAt)) {
      best = rows
    }
  }
  screen.dispose()
  assert.ok(idle)
  const windows = limitsReader()(
    { claude: { provider: 'claude', updatedAt: now, buckets: best } },
    now
  )
  assert.deepEqual(
    windows.map((l) => [l.window, l.left, l.reset, l.resetLabel]),
    [
      ['This week', 88, Date.parse('2025-12-24T18:00Z'), 'Wed Dec 24, 1 PM'],
      ['This week, Fable', 82, Date.parse('2025-12-24T18:00Z'), 'Wed Dec 24, 1 PM']
    ]
  )
  console.log(
    'Captured VT frames',
    windows.map((x) => [x.window, x.left, x.resetLabel])
  )
}
const program = join(dir, 'programs')
mkdirSync(program)
writeFileSync(
  join(program, 'claude'),
  `#!/usr/bin/python3
import os,tty,time
tty.setraw(0)
os.write(1,open('initial','rb').read())
time.sleep(.17)
os.write(1,open('later','rb').read())
data=os.read(0,100)
open('input','wb').write(data)
if data==b'/usage\\r':
 os.write(1,b'\\x1b[2J\\x1b[HCurrent week (all models)\\r\\n12% used\\r\\nResets Dec 24, 1pm (America/Toronto)\\r\\n')
time.sleep(5)
`,
  { mode: 0o700 }
)
const idle =
  ' ▐▛███▛█   Claude Code v2.1.352\r\n▝▜██████▀  Fable 5.2 with high effort · Claude Ultra\r\n ▝▝   ▝▝   ~/sample\r\n────────────\r\n❯ Try "hello"\r\n────────────\r\n  ? for shortcuts\r\n'
for (const [name, notice, error] of [
  ['idle', '', null],
  ['trust', 'Do you trust this folder?\r\n❯ No, exit\r\n Yes, I trust this folder', /trust/],
  [
    'memory',
    'Turn on cloud memory for local sessions?\r\n❯ Yes, turn on\r\n Not now · enter to select',
    /cloud memory/
  ],
  ['update', 'Update available. Install now?', /update/],
  ['login', 'Please sign in', /sign in/],
  ['unknown', '❯ Continue\r\n  Cancel', /usual prompt/],
  ['confirm', 'Enter to confirm', /choice/]
]) {
  const cwd = join(dir, name)
  mkdirSync(cwd)
  writeFileSync(join(cwd, 'input'), '')
  writeFileSync(join(cwd, 'initial'), idle)
  writeFileSync(join(cwd, 'later'), notice)
  if (error) {
    await assert.rejects(claudeUsage(cwd), error)
  } else {
    assert.equal(await claudeUsage(cwd), true)
  }
  const input = readFileSync(join(cwd, 'input'), 'utf8')
  assert.equal(input, error ? '' : '/usage\r')
  console.log(name, input.length, 'bytes')
}
const read = quotaReader(
  { folder: dir, available: ['claude'], board: { nodes: [{ agent: 'claude' }] } },
  new Map()
)
await assert.rejects(read('claude'), /first reply/)
