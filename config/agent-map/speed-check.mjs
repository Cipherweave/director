// Generated-board CPU and CDP check: node speed-check.mjs <source checkout> <built app> <new evidence folder>
import { build } from 'esbuild'
import { existsSync, mkdirSync, writeFileSync } from 'node:fs'
import { resolve, join } from 'node:path'
import { spawn } from 'node:child_process'

const [source, appDir, evidence] = process.argv.slice(2).map((p) => resolve(p))
mkdirSync(evidence, { recursive: true })
const root = resolve(import.meta.dirname, '../..')
const path = (file) => JSON.stringify(join(source, 'src/director', file))
const indexed = existsSync(join(source, 'src/director/board-index.ts'))
const script = `
const {app, BrowserWindow, ipcMain} = require('electron')
const {writeFileSync} = require('node:fs')
const {largeBoard} = require(${JSON.stringify(join(root, 'src/director/fixtures/board-speed.ts'))})
const {mapBoard} = require(${path('board.ts')})
const {teamNote} = require(${path('team-note.ts')})
const {turnNote} = require(${path('turn-note.ts')})
const {teamList} = require(${path('team.ts')})
const {freeBy} = require(${path('free-work.ts')})
const {selfSync} = require(${path('self-sync.ts')})
${indexed ? `const {readBoard} = require(${path('board-index.ts')}); const {windowBoard} = require(${path('window-view.ts')})` : 'const readBoard = (b,f) => f(); const windowBoard = v => v.board'}
app.setPath('userData', ${JSON.stringify(join(evidence, 'profile'))})
app.disableHardwareAcceleration()
const wait = ms => new Promise(r=>setTimeout(r,ms))
const out = ${JSON.stringify(evidence)}
const board = largeBoard()
const view = {board,folder:'/tmp/generated-sample-folder',available:['claude'],roles:{director:'',manager:''},theme:'dark',tabs:[],screens:[]}
const actors = board.nodes.slice(0,12)
const blocks = []
let win
function change() {
 const start = performance.now()
 selfSync(board, Date.now())
 readBoard(board,()=>{
  mapBoard(board,Date.now())
  for(const n of actors) {teamNote(board,n,Date.now());turnNote(board,n,Date.now())}
  freeBy(board,actors); teamList(board,actors[0])
 })
 blocks.push(performance.now()-start)
 return {...view,board:windowBoard(view)}
}
ipcMain.handle('director',(_,c)=>{
 if(c.action==='view') return change()
 if(c.action==='sample') return {at:Date.now(),cpu:2,gpu:0,memory:{free:12e9,total:16e9},disk:{free:100e9,total:200e9},agents:[],limits:[],room:4,reason:'',summary:'',miss:{}}
 if(c.action==='models')return []
})
app.whenReady().then(async()=>{
 win = new BrowserWindow({width:1440,height:900,useContentSize:true,show:false,webPreferences:{preload:${JSON.stringify(join(appDir, 'preload.cjs'))},contextIsolation:true,sandbox:true,backgroundThrottling:false}})
 win.webContents.on('console-message',(_event,...args)=>{ if(args.some(x=>String(x).includes('Error'))) console.error(...args) })
 await win.loadFile(${JSON.stringify(join(appDir, 'ui/index.html'))})
 win.webContents.debugger.attach('1.3')
 const cdp=(m,p)=>win.webContents.debugger.sendCommand(m,p)
 await cdp('Performance.enable')
 await wait(5000)
 const viewport=await cdp('Runtime.evaluate',{expression:'({width:innerWidth,height:innerHeight})',returnByValue:true})
 if(viewport.result.value.width!==1440 || viewport.result.value.height!==900)throw new Error('Unexpected viewport '+JSON.stringify(viewport.result.value))
 const errors=await cdp('Runtime.evaluate',{expression:'document.body.innerText.slice(0,300)',returnByValue:true})
 const screenshot=await cdp('Page.captureScreenshot',{format:'png'})
 writeFileSync(out+'/window.png',Buffer.from(screenshot.data,'base64'))
 const getRenderer=()=>app.getAppMetrics().filter(m=>m.type==='Tab').reduce((n,m)=>n+(m.cpu.cumulativeCPUUsage??0),0)
 const cpu0=getRenderer(),main0=process.cpuUsage(),start=performance.now()
 let lag=0,last=performance.now()
 const heartbeat=setInterval(()=>{const now=performance.now();lag=Math.max(lag,now-last-10);last=now},10)
 await wait(30000)
 clearInterval(heartbeat)
 const seconds=(performance.now()-start)/1000,cpu=process.cpuUsage(main0)
 const result={atRest:true,openChatMessages:board.nodes[0].messages.length,viewport:viewport.result.value,seconds,rendererCorePercent:100*(getRenderer()-cpu0)/seconds,mainCorePercent:(cpu.user+cpu.system)/10000/seconds,longestChangeMs:Math.max(...blocks),longestHeartbeatDelayMs:lag,payloadBytes:Buffer.byteLength(JSON.stringify({...view,board:windowBoard(view)})),body:errors.result.value,changes:blocks.length}
 writeFileSync(out+'/result.json',JSON.stringify(result,null,2))
 if(${indexed}) {
  const read=await cdp('Runtime.evaluate',{expression:"document.querySelectorAll('.scroll.messages .pair,.scroll.messages .user').length",returnByValue:true})
  if(read.result.value!==4580)throw new Error('The open chat is incomplete')
  writeFileSync(out+'/dom.json',JSON.stringify({messages:read.result.value},null,2))
 }
 win.destroy();app.quit()
}).catch(e=>{console.error(e);app.exit(1)})
`
const entry = join(evidence, 'driver.cjs')
await build({
  stdin: { contents: script, resolveDir: source, sourcefile: 'speed-window.js' },
  outfile: entry,
  bundle: true,
  platform: 'node',
  conditions: ['orca-source'],
  external: ['electron']
})
const child = spawn(join(root, 'node_modules/electron/dist/electron'), ['--no-sandbox', entry], {
  stdio: 'inherit',
  env: {
    ...process.env,
    ELECTRON_RUN_AS_NODE: '',
    ORCA_BACKGROUND_LAUNCH: '1',
    ORCA_MAP_ROOT: join(evidence, 'data'),
    ORCA_MAP_TERMINAL_HOME: evidence,
    ORCA_MAP_TERMINAL_PATH: '/usr/bin:/bin'
  }
})
process.exitCode = await new Promise((done) => child.on('exit', (code) => done(code ?? 1)))
