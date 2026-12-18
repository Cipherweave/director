import { build } from 'esbuild'
import assert from 'node:assert/strict'
import { copyFileSync, readFileSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createRequire } from 'node:module'

const dir = mkdtempSync(join(tmpdir(), 'Director Dev usage '))
const portable = process.argv[2] === '--portable'
const win = process.platform === 'win32'
const require = createRequire(import.meta.url)
process.env.ORCA_MAP_ROOT = dir
const program = join(dir, 'programs')
mkdirSync(program)
if (portable) {
  const bin = join(dir, 'director/bin')
  mkdirSync(bin, { recursive: true })
  copyFileSync(process.argv[3], join(bin, win ? 'director.exe' : 'director'))
  Object.assign(process.env, {
    HOME: dir,
    USERPROFILE: dir,
    LOCALAPPDATA: dir,
    APPDATA: dir,
    ORCA_FAKE: 'forbidden',
    PATH: program
  })
}

await build({
  bundle: true,
  conditions: ['orca-source'],
  define: { 'process.env.DIRECTOR_PACKAGED': JSON.stringify(portable ? '1' : '0') },
  platform: 'node',
  stdin: {
    resolveDir: process.cwd(),
    contents: `
 export * from './src/director/runtime'
 export * from './src/director/usage-screen'
 export * from './src/director/limits'
 export * from './src/main/memory/map-limits'
 `
  },
  outfile: join(dir, 'director/fixture.cjs')
})
const {
  usageScreen,
  parseUsage,
  idlePrompt,
  claudeUsage,
  quotaReader,
  limitsReader,
  initialize,
  launchProgram,
  discover
} = require(join(dir, 'director/fixture.cjs'))
const now = Date.parse('2025-12-17T20:00Z')
const captured = process.argv[2] && !portable && readFileSync(process.argv[2])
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
if (portable) {
  const fake = join(program, 'fixture.cjs')
  writeFileSync(
    fake,
    `const fs=require('node:fs')
 if(Object.keys(process.env).some(k=>/^ORCA_/i.test(k))||!process.env.DIRECTOR_CLI)process.exit(19)
 if(!process.stdin.isTTY)process.exit(20)
 if(process.argv[2]==='--session-id'){
   for (const arg of process.argv.slice(2)) console.log(arg)
   process.exitCode=7
   return
 }
 process.stdin.setRawMode(true)
 process.stdout.write(fs.readFileSync('initial'))
 setTimeout(()=>process.stdout.write(fs.readFileSync('later')),170)
 process.stdin.on('data',chunk=>{
 fs.appendFileSync('input',chunk)
 if(fs.readFileSync('input','utf8')==='/usage\\r')process.stdout.write('\\x1b[2J\\x1b[HCurrent week (all models)\\r\\n12% used\\r\\nResets Dec 24, 1pm (America/Toronto)\\r\\n')
 })
 `
  )
  if (win) {
    copyFileSync(process.execPath, join(program, 'node.exe'))
    writeFileSync(
      join(program, 'claude.cmd'),
      '@echo off\nGOTO start\n:find_dp0\nSET dp0=%~dp0\nEXIT /b\n:start\nSETLOCAL\nCALL :find_dp0\nIF EXIST "%dp0%\\node.exe" (\nSET "_prog=%dp0%\\node.exe"\n) ELSE (\nSET "_prog=node"\nSET PATHEXT=%PATHEXT:;.JS;=;%\n)\nendLocal & goto #_undefined_# 2>NUL || title %COMSPEC% & "%_prog%" "%dp0%\\fixture.cjs" %*\n'
    )
  } else {
    writeFileSync(
      join(program, 'claude'),
      `#!/bin/sh\nexec "${process.execPath}" "${fake}" "$@"\n`,
      {
        mode: 0o700
      }
    )
  }
  initialize()
  const view = {}
  await discover(view)
  assert.ok(view.available.includes('claude'))
  const settings = join(dir, 'Hook files', 'a & b ^ %COMSPEC%.json')
  const child = launchProgram(
    dir,
    'claude',
    ['--session-id', 'session with spaces', '--settings', settings, 'literal "quoted" value'],
    'interactive'
  )
  child.stdin.write(`${JSON.stringify({ cols: 600, rows: 24 })}\n`)
  child.stderr.resume()
  const echo = usageScreen()
  echo.resize(600, 24)
  const timeout = setTimeout(() => child.kill(), 10000)
  try {
    for await (const chunk of child.stdout) {
      await new Promise((done) => echo.feed(chunk, done))
    }
    assert.deepEqual(echo.text().split('\n').filter(Boolean), [
      '--session-id',
      'session with spaces',
      '--settings',
      settings,
      'literal "quoted" value'
    ])
    console.log('Exact arguments through the portable interactive host')
  } finally {
    clearTimeout(timeout)
    child.stdin.end()
    echo.dispose()
  }
} else {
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
}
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
await assert.rejects(read('claude'))
