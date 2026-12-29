// Row marks after a fresh install: the installed app, a new home and a stand-in Claude that never
// marks a row. Each row must read what happened to its helper, and the saved list must say the same.
// Run after clean-package.mjs build, or with CHECKLIST_APP=<a built dev app folder>.
// CHECKLIST_PLANT=1 expects one wrong mark: the run must fail.
import { spawn } from 'node:child_process'
import { appendFileSync, closeSync, existsSync, mkdirSync, mkdtempSync, openSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { chromium } from 'playwright-core'
import { store } from './build-room.mjs'
import { evidence, install } from './clean-package.mjs'
import { removeAtExit } from './test-folder.mjs'

const STAND_IN = String.raw`#!/usr/bin/python3
"""Offline Claude stand-in. Never marks a row by itself. A helper follows the JOB word of its task."""
import datetime,json,os,queue,re,subprocess,sys,threading,time
A=sys.argv[1:]
if '--version' in A: print('2.1.353 (Claude Code)');sys.exit()
H=os.environ['HOME'];B=os.environ['CHECK_PROOF']
sid=next((A[i+1] for i,x in enumerate(A[:-1]) if x in ('--resume','--session-id')),None)
if not sid: sys.exit(0)
cli=os.environ['DIRECTOR_CLI'];chat=H+'/.claude/projects/demo/'+sid+'.jsonl';os.makedirs(os.path.dirname(chat),exist_ok=True)
jobs=queue.Queue();lock=threading.RLock()
def log(file,**kw):
 with lock,open(B+'/'+file,'a') as f:f.write(json.dumps(dict(at=time.time()*1000,sid=sid,agent='claude',**kw))+'\n')
def row(o):
 with lock,open(chat,'a') as f:f.write(json.dumps(dict(sessionId=sid,uuid=str(time.time_ns()),timestamp=datetime.datetime.now(datetime.timezone.utc).isoformat(),**o))+'\n')
def hook(name,text='',**kw):
 r=subprocess.run([cli,'--director-hook'],input=json.dumps(dict(session_id=sid,hook_event_name=name,transcript_path=chat,prompt=text,last_assistant_message=text,**kw)),capture_output=True,text=True,timeout=25)
 if r.returncode:log('errors.jsonl',hook=name,err=r.stderr[:300])
def mcp(args):
 req={'jsonrpc':'2.0','id':1,'method':'tools/call','params':{'name':'orchestration','arguments':{'args':args}}}
 r=subprocess.run([cli,'--director-mcp'],input=json.dumps(req)+'\n',capture_output=True,text=True,timeout=30);log('calls.jsonl',args=args,out=r.stdout[:500])
def paint(above,draft=''):
 sys.stdout.write('\x1b[2J\x1b[HClaude Code v2.1.353\r\n'+above+'\r\n\r\n'+'─'*36+'\r\n❯ '+draft+'\r\n'+'─'*36+'\r\n  ? for shortcuts');sys.stdout.flush()
def answer(t):
 row({'type':'assistant','message':{'role':'assistant','content':t,'model':'offline-stand-in'}});hook('Stop',t);paint('● '+t)
def turn(text,delivered):
 paint('✶ Working… (esc to interrupt)')
 if delivered: row({'type':'attachment','attachment':{'type':'hook_additional_context','content':text}})
 else: row({'type':'user','message':{'role':'user','content':text}});hook('UserPromptSubmit',text)
 log('prompts.jsonl',text=text[:600],delivered=delivered)
 m=re.search(r'JOB-(\w+)',text);mine=B+'/job-'+sid
 if m and not os.path.exists(mine):open(mine,'w').write(m[1])
 job=open(mine).read() if os.path.exists(mine) else None
 if job and not os.path.exists(B+'/ran-'+job):
  act=B+'/act-'+job
  while not os.path.exists(act):
   time.sleep(.5);hook('PostToolUse',tool_name='Read',tool_use_id='s'+str(time.time_ns()))
  what=open(act).read().strip();os.unlink(act);log('acts.jsonl',job=job,what=what)
  if what=='fail':
   # Written first: opened again after the crash, it only answers and does not go on working.
   open(B+'/ran-'+job,'w').write(what);os._exit(1)
  if what=='limit':
   open(B+'/ran-'+job,'w').write(what);hook('StopFailure',error='rate_limit');paint('limit');return
  if what=='done':mcp(['worker-done','--result',job+' is finished.'])
  open(B+'/ran-'+job,'w').write(what);answer(job+' answered.');return
 again=B+'/again-'+(job or '')
 if job and os.path.exists(again):
  os.unlink(again);mcp(['worker-done','--result',job+' is finished, second report.']);answer('Reported again.');return
 answer('Noted.')
def waiter():
 while True:
  r=subprocess.run([cli,'--director-hook','wait'],input=json.dumps({'session_id':sid,'hook_event_name':'SessionStart'}),env={**os.environ,'AI_AGENT':'claude-code_2-1-353'},capture_output=True,text=True,timeout=750)
  if r.returncode==2 and r.stderr.strip():jobs.put((r.stderr.strip(),True))
  time.sleep(.2)
def inputter():
 buf=b'';paste=False
 while True:
  c=os.read(0,1)
  if not c:os._exit(0)
  buf+=c
  if buf.endswith(b'\x1b[200~'):paste=True
  if buf.endswith(b'\x1b[201~'):paste=False
  if c not in (b'\r',b'\n') and not re.search(rb'\x1b(?:\[[0-9;]*)?$',buf):paint('Offline stand-in',buf.decode('utf8','ignore').replace('\x1b[200~','').replace('\x1b[201~',''))
  if c in (b'\r',b'\n') and not paste:
   text=buf.decode('utf8','replace').replace('\x1b[200~','').replace('\x1b[201~','').strip();buf=b''
   if text:jobs.put((text,False))
def control():
 path=B+'/control-'+sid+'.jsonl';done=B+'/control-'+sid+'.done'
 while True:
  if os.path.exists(path):
   lines=open(path).readlines();n=int(open(done).read()) if os.path.exists(done) else 0
   for l in lines[n:]:
    n+=1;open(done,'w').write(str(n));mcp(json.loads(l)['args'])
  time.sleep(.2)
subprocess.run(['stty','-echo','-icanon','min','1','time','0'],stdin=sys.stdin)
paint('Offline stand-in');hook('SessionStart')
log('sessions.jsonl',resume='--resume' in A)
for f in (waiter,inputter,control):threading.Thread(target=f,daemon=True).start()
while True:turn(*jobs.get())
`

mkdirSync(evidence, { recursive: true })
const work = mkdtempSync(join(tmpdir(), 'dl-'))
removeAtExit(work)
const home = join(work, 'home')
const tools = join(home, '.local/bin')
const proof = join(work, 'proof')
const project = join(work, 'project')
for (const folder of [tools, proof, project]) {
  mkdirSync(folder, { recursive: true })
}
writeFileSync(join(project, 'notes.txt'), 'one\n')
writeFileSync(join(tools, 'claude'), STAND_IN, { mode: 0o700 })
const env = {
  PATH: `${tools}:/usr/bin:/bin`,
  DISPLAY: process.env.DISPLAY,
  XAUTHORITY: process.env.XAUTHORITY,
  LANG: 'C.UTF-8',
  SHELL: '/bin/bash',
  HOME: home,
  TMPDIR: work,
  XDG_RUNTIME_DIR: home,
  DIRECTOR_BACKGROUND_LAUNCH: '1',
  APP_DEMO_HOME: home,
  CHECK_PROOF: proof
}
const built = process.env.CHECKLIST_APP
const exe = built ? resolve('node_modules/electron/dist/electron') : install({ ...process.env, HOME: home })
const data = join(home, `.local/share/director-${built ? 'dev-' : ''}appimage/data`)
const lines = []
const note = (text) => {
  console.log(text)
  lines.push(text)
  // The planted run has its own file, so the normal run's log stays.
  writeFileSync(join(evidence, `checklist-check${process.env.CHECKLIST_PLANT ? '-planted-points' : ''}.log`), `${lines.join('\n')}\n`)
}
const wait = (ms) => new Promise((done) => setTimeout(done, ms))
async function until(test, name, timeout = 60000) {
  const end = Date.now() + timeout
  while (Date.now() < end) {
    const value = await test()
    if (value) {
      return value
    }
    await wait(200)
  }
  throw new Error(`Timed out: ${name}`)
}

let child, page, browser
const cmd = (action, fields = {}) =>
  page.evaluate((c) => window.director.command(c), { action, ...fields })
const state = () => cmd('view')
const node = async (name) => (await state()).board.nodes.find((n) => n.name === name && !n.removed)
const rows = async () => (await state()).board.areas.flatMap((a) => a.checks)

async function open() {
  const output = openSync(join(evidence, 'checklist-app.log'), 'a')
  child = spawn(
    exe,
    [...(built ? [built] : []), '--no-sandbox', '--disable-gpu', '--disable-background-timer-throttling', '--disable-renderer-backgrounding', '--remote-debugging-port=0'],
    { env, stdio: ['ignore', output, output] }
  )
  closeSync(output)
  const portFile = join(data, 'director/DevToolsActivePort')
  const address = await until(async () => {
    if (child.exitCode !== null) {
      throw new Error(`App exited: ${child.exitCode}`)
    }
    if (!existsSync(portFile)) {
      return undefined
    }
    const port = readFileSync(portFile, 'utf8').split('\n')[0]
    try {
      const answer = await fetch(`http://127.0.0.1:${port}/json/version`, { signal: AbortSignal.timeout(1500) })
      return (await answer.json()).webSocketDebuggerUrl
    } catch {
      return undefined
    }
  }, 'debugging endpoint')
  browser = await chromium.connectOverCDP(address)
  page = browser.contexts()[0].pages()[0]
  await until(() => page.locator('main').count(), 'first page')
  const window_ = await page.context().newCDPSession(page)
  await window_.send('Emulation.setDeviceMetricsOverride', { width: 1600, height: 1100, deviceScaleFactor: 1, mobile: false })
}
async function close() {
  await page.evaluate(() => setTimeout(() => window.director.command({ action: 'window', text: 'close' }), 50))
  await until(() => child.exitCode !== null, 'app saved and closed')
  await browser.close().catch(() => {})
}
let asked = 0
async function directorReady() {
  await until(async () => {
    const director = (await state()).board.nodes[0]
    if (director && !director.ready && asked < 2 && (director.question || director.state === 'Waiting')) {
      asked++
      await wait(1000)
      await cmd('input', { id: director.screen, text: '\r' })
    }
    return director?.ready
  }, 'Director ready', 90000)
}

const control = (chat, args) => appendFileSync(join(proof, `control-${chat}.jsonl`), `${JSON.stringify({ args })}\n`)
const tell = (job, what) => writeFileSync(join(proof, `act-${job}`), what)

const wrong = []
let points = 0
function expectThat(holds, point) {
  points++
  note(`${holds ? 'PASS' : 'FAIL'} ${point}`)
  if (!holds) {
    wrong.push(point)
  }
}
// What the window shows: the app's state holds no mark, the window works it out.
const shownMark = (row) =>
  page.evaluate((text) => {
    const label = [...document.querySelectorAll('.am-text')].filter((e) => e.textContent === text).at(-1)
    return label?.closest('.am-task')?.querySelector('.am-box')?.getAttribute('data-mark')
  }, row)
async function mark(row, expected, point) {
  let seen
  await until(async () => {
    // A ticked row leaves the open list: then its saved state says done.
    seen = (await shownMark(row)) ?? ((await rows()).find((c) => c.text === row)?.state === 'done' ? 'done' : undefined)
    return seen === expected
  }, point, 45000).catch(() => {})
  expectThat(seen === expected, `${point}: "${row}" reads ${seen}, expected ${expected}`)
}
const found = (value) => (Array.isArray(value?.areas) && value.areas.some((a) => a.checks?.length) ? value : Object.values(value && typeof value === 'object' ? value : {}).map(found).find(Boolean))
// The app saves what changed at most every 4 s (tab-files.ts stateFile), into director.json.changes; the
// limit leaves room for a slow computer and a write under way.
const SAVE_LIMIT = 10000
async function saved(when) {
  const began = Date.now()
  let shown, differ, took
  for (;;) {
    shown = await rows()
    let disk = []
    try {
      disk = found(store(join(data, 'director.json')))?.areas.flatMap((a) => a.checks) ?? []
    } catch {
      // Read in the middle of a write: the next round reads it again.
    }
    differ = shown.filter((c) => {
      const kept = disk.find((d) => d.text === c.text)
      return !kept || kept.state !== c.state || Boolean(kept.ready) !== Boolean(c.ready) || kept.failed !== c.failed
    })
    took = Date.now() - began
    if ((shown.length > 0 && !differ.length) || took >= SAVE_LIMIT) {
      break
    }
    await wait(200)
  }
  const how = differ.length
    ? `, not for ${differ.map((c) => c.text).join(', ')} after ${took} ms`
    : ` (after ${took} ms, limit ${SAVE_LIMIT})`
  expectThat(shown.length > 0 && !differ.length, `${when}: the saved list says what the window says${how}`)
}

const CASES = ['hands in', 'ends silently', 'program dies', 'is stopped']
const ACT = { 'hands in': 'done', 'ends silently': 'end', 'program dies': 'fail' }
const row = (name) => `The helper that ${name}`
try {
  await open()
  const model = 'claude-haiku-5-5'
  await cmd('settings', { settings: { ...(await state()).settings, force: true, motion: 'Never', realTerminal: true, teamTerminal: true, manager: { agent: 'claude', model, folder: project }, helper: { agent: 'claude', model, folder: project } } })
  await cmd('folder', { text: project, agent: 'claude', model, effort: 'low', force: true })
  await directorReady()
  const rootChat = (await state()).board.nodes[0].conversation
  control(rootChat, ['manager-start', '--name', 'Garden', '--spec', 'Wait for orders.'])
  const manager = await until(async () => {
    const n = await node('Garden')
    return n?.ready && n
  }, 'manager ready', 90000)
  for (const name of CASES) {
    control(manager.conversation, ['checklist', '--add', row(name)])
  }
  await until(async () => (await rows()).length >= CASES.length, 'rows written')
  for (const [i, name] of CASES.entries()) {
    control(manager.conversation, ['worker-start', '--task-title', `Helper ${i}`, '--agent', 'claude', '--model', model, '--effort', 'low', '--reads', 'yes', '--item', row(name), '--spec', `JOB-H${i} Read notes.txt.`])
  }
  await until(async () => {
    const all = await Promise.all(CASES.map((_, i) => node(`Helper ${i}`)))
    return all.every((n) => n?.state === 'Working')
  }, 'all helpers working', 180000)
  for (const name of CASES) {
    await mark(row(name), 'doing', 'While the helper works')
  }
  await saved('While the helpers work')
  for (const [i, name] of CASES.entries()) {
    if (ACT[name]) {
      tell(`H${i}`, ACT[name])
    }
  }
  control(manager.conversation, ['worker-stop', '--name', 'Helper 3', '--reason', 'Not needed', '--force', 'yes'])
  await wait(20000)
  // No helper is on these rows any more, and nothing was checked: begun, never ticked by itself.
  for (const name of CASES) {
    const expected = process.env.CHECKLIST_PLANT && name === 'hands in' ? 'done' : 'started'
    await mark(row(name), expected, 'After the helper ended')
  }
  await saved('After the helpers ended')
  control(rootChat, ['checklist', '--done', row('hands in'), '--proof', 'Read the file'])
  await mark(row('hands in'), 'done', 'The Director ticks')
  await saved('After the tick')
  await close()
  await open()
  await directorReady()
  await mark(row('hands in'), 'done', 'After a restart of the app')
  for (const name of CASES.slice(1)) {
    await mark(row(name), 'started', 'After a restart of the app')
  }
  await saved('After a restart')
  await close()
} catch (error) {
  wrong.push(error.message)
  note(`FAIL the run stopped: ${error.message}`)
} finally {
  if (child && child.exitCode === null) {
    child.kill('SIGTERM')
  }
}
note(`CHECKLIST ${points} points, ${wrong.length} failed`)
process.exit(wrong.length ? 1 : 0)
