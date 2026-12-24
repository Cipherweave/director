// What the open window costs while a large made-up team works: memory taken, bytes sent, processor.
// node window-check.mjs <source checkout> <built app> <new evidence folder> [seconds] [slow]
// slow: the window gets a tenth of the time it needs, as on a busy computer.
import { build } from 'esbuild'
import { mkdirSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { spawn } from 'node:child_process'

const [source, appDir, evidence] = process.argv.slice(2, 5).map((p) => resolve(p))
const seconds = Number(process.argv[5] ?? 15)
const slow = process.argv[6] === 'slow'
mkdirSync(join(evidence, 'data'), { recursive: true })
const root = resolve(import.meta.dirname, '../..')
const from = (file) => JSON.stringify(join(source, 'src/director', file))
const script = `
const { app, BrowserWindow, ipcMain } = require('electron')
const { readFileSync, writeFileSync } = require('node:fs')
const { serialize } = require('node:v8')
const { isDeepStrictEqual } = require('node:util')
const { workingTeam, work } = require(${JSON.stringify(join(root, 'src/director/fixtures/working-team.ts'))})
const { workspace } = require(${from('workspace.ts')})
const { remoteDeck } = require(${from('remote-deck.ts')})
const out = ${JSON.stringify(evidence)}
app.setPath('userData', out + '/profile')
app.disableHardwareAcceleration()
const wait = (ms) => new Promise((done) => setTimeout(done, ms))
// Without undefined, which no part of the window tells from a field that is not there.
const plain = (v) => JSON.parse(JSON.stringify(v))
const stat = (pid) => {
  const f = readFileSync('/proc/' + pid + '/stat', 'utf8').split(') ')[1].split(' ')
  const rss = Number(/VmRSS:\\s+(\\d+)/.exec(readFileSync('/proc/' + pid + '/status', 'utf8'))[1]) / 1024
  return { faults: Number(f[7]), cpu: (Number(f[11]) + Number(f[12])) / 100, rss }
}
app.whenReady().then(async () => {
  const win = new BrowserWindow({ width: 1440, height: 900, show: false, webPreferences: { preload: ${JSON.stringify(join(appDir, 'preload.cjs'))}, contextIsolation: true, sandbox: true, backgroundThrottling: false } })
  const deck = remoteDeck(win)
  const view = workingTeam()
  const store = Buffer.byteLength(JSON.stringify(view))
  const desk = workspace(view, out + '/data/director.json', win, deck)
  deck.bind(desk)
  ipcMain.handle('director', (_, c) => deck.act(c))
  win.webContents.on('console-message', (e) => { if (e.level === 'error') console.error(e.message) })
  await win.loadFile(${JSON.stringify(join(appDir, 'ui/index.html'))})
  await wait(6000)
  const live = desk.list[0].view
  // The programs are not there: the made-up team works on without them.
  for (const n of live.board.nodes) if (!n.archived) { n.state = 'Working'; n.line = 'Working' }
  live.selected = live.board.nodes[0].id
  desk.show()
  await wait(1000)
  const page = win.webContents.getOSProcessId()
  const shownInPage = () => win.webContents.executeJavaScript(\`(() => {
    const box = document.getElementById('root')
    const walk = (f) => f && (f.type?.name && f.memoizedState?.memoizedState?.board ? f.memoizedState.memoizedState : walk(f.child) ?? walk(f.sibling))
    return JSON.stringify(walk(box[Object.keys(box).find((k) => k.startsWith('__reactContainer'))]))
  })()\`)
  async function same() {
    await wait(400)
    const page = JSON.parse(await shownInPage())
    return isDeepStrictEqual(page, plain(await deck.act({ action: 'view' })))
  }
  const send = win.webContents.send.bind(win.webContents)
  let updates = 0, bytes = 0, weigh = false
  const went = []
  win.webContents.send = (channel, ...args) => {
    if (channel === 'view') { updates++; went.push(Date.now()); if (weigh) bytes += serialize(args).length }
    return send(channel, ...args)
  }
  let step = 0
  const go = (every) => setInterval(() => { work(live.board, step++); desk.show() }, every)
  async function run(name, every) {
    // Weighing copies the update itself, so it has a time of its own.
    weigh = true; updates = bytes = 0
    let timer = go(every)
    await wait(3000)
    const each = bytes / Math.max(1, updates)
    weigh = false; updates = 0
    console.log('MARK start ' + name)
    const pids = { main: process.pid, window: page }
    const before = Object.fromEntries(Object.entries(pids).map(([k, p]) => [k, stat(p)]))
    const low = {}, high = {}
    const look = setInterval(() => { for (const k in pids) { const r = stat(pids[k]).rss; low[k] = Math.min(low[k] ?? r, r); high[k] = Math.max(high[k] ?? 0, r) } }, 250)
    const began = Date.now()
    await wait(${seconds} * 1000)
    const took = (Date.now() - began) / 1000
    clearInterval(look); clearInterval(timer)
    console.log('MARK end ' + name)
    const row = { name, updatesPerSecond: updates / took, bytesPerUpdate: each }
    for (const k in pids) {
      const now = stat(pids[k])
      row[k] = { newPagesMBPerSecond: (now.faults - before[k].faults) * 4096 / 1048576 / took, corePercent: 100 * (now.cpu - before[k].cpu) / took, lowMB: low[k], highMB: high[k], seconds: took }
    }
    row.same = await same()
    return row
  }
  if (${slow}) {
    await win.webContents.executeJavaScript('window.came = []; window.director.subscribe(() => came.push(Date.now())); window.busy = setInterval(() => { const end = performance.now() + 900; while (performance.now() < end); }, 1000); 0')
    const memory = []
    const timer = go(40)
    const began = Date.now()
    updates = went.length = 0
    // It ends early before the computer itself runs short.
    while (Date.now() - began < ${seconds} * 1000 && (memory.at(-1) ?? 0) < 2000) {
      await wait(1000)
      memory.push(Math.round(stat(page).rss))
    }
    clearInterval(timer)
    const sent = updates, steps = step, worked = (Date.now() - began) / 1000
    const last = live.board.nodes[((step - 1) * 7) % 30]
    const newest = last.line
    const from = Date.now()
    const has = async () => JSON.parse(await shownInPage()).board.nodes.find((n) => n.id === last.id).line === newest
    while (!(await has()) && Date.now() - from < 30000) await wait(20)
    const newestAfterMs = Date.now() - from
    const came = (await win.webContents.executeJavaScript('came')).filter((t) => t >= began)
    const mostWaiting = Math.max(...went.map((t, i) => i + 1 - came.filter((c) => c <= t).length))
    await win.webContents.executeJavaScript('clearInterval(window.busy)')
    await wait(3000)
    writeFileSync(out + '/result.json', JSON.stringify({ rows: [], slow: { worked, changes: steps, sent, mostWaiting, memoryMB: memory.join(' '), newestAfterMs, same: await same() } }, null, 2))
    app.exit(0)
    return
  }
  const rows = [await run('team works', 40), await run('one agent now and then', 1000)]
  live.selected = live.board.nodes[3].id; desk.show()
  const afterPick = await same()
  win.webContents.reload(); await wait(3000)
  const afterReload = await same()
  writeFileSync(out + '/result.json', JSON.stringify({ storeBytes: store, rows, afterPick, afterReload }, null, 2))
  await desk.stop(); win.destroy(); app.exit(0)
}).catch((e) => { console.error(e); app.exit(1) })
`
const entry = join(evidence, 'driver.cjs')
await build({
  stdin: { contents: script, resolveDir: source, sourcefile: 'window-check.js' },
  outfile: entry,
  bundle: true,
  platform: 'node',
  conditions: ['orca-source'],
  external: ['electron'],
  logLevel: 'error'
})
const child = spawn(
  join(root, 'node_modules/electron/dist/electron'),
  ['--no-sandbox', '--js-flags=--trace-gc', entry],
  {
    stdio: ['ignore', 'pipe', 'inherit'],
    env: {
      ...process.env,
      ELECTRON_RUN_AS_NODE: '',
      ORCA_BACKGROUND_LAUNCH: '1',
      ORCA_MAP_ROOT: join(evidence, 'data'),
      ORCA_MAP_TERMINAL_HOME: evidence,
      ORCA_MAP_TERMINAL_PATH: '/usr/bin:/bin',
      HOME: evidence
    }
  }
)
let log = ''
child.stdout.on('data', (d) => (log += d))
const code = await new Promise((done) => child.on('exit', (code) => done(code ?? 1)))
if (code) {
  process.exit(code)
}
writeFileSync(join(evidence, 'gc.log'), log)
// Taken between two collections: the heap before this one, less what the last one left.
const { default: result } = await import(join(evidence, 'result.json'), { with: { type: 'json' } })
let name
const taken = {}
const left = {}
for (const line of log.split('\n')) {
  const mark = /MARK (start|end) (.*)/.exec(line)
  if (mark) {
    name = mark[1] === 'start' ? mark[2] : undefined
  }
  const m =
    /\[(\d+):(0x[0-9a-f]+)\].*?(?:Scavenge|Mark-Compact).*? ([\d.]+) \([\d.]+\) -> ([\d.]+)/.exec(
      line
    )
  if (m) {
    const heap = m[1] + m[2]
    if (name && left[heap] !== undefined) {
      const of = Number(m[1]) === child.pid ? 'main' : 'window'
      taken[name] ??= { main: 0, window: 0 }
      taken[name][of] += Math.max(0, m[3] - left[heap])
    }
    left[heap] = Number(m[4])
  }
}
for (const row of result.rows) {
  for (const of of ['main', 'window']) {
    row[of].heapTakenMBPerSecond = (taken[row.name]?.[of] ?? 0) / row[of].seconds
  }
}
writeFileSync(join(evidence, 'result.json'), JSON.stringify(result, null, 2))
console.log(JSON.stringify(result, null, 2))
