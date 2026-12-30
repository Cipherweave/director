// Compare generated-chat switches in two hidden builds. Run once per checkout/build pair.
import { build } from 'esbuild'
import { existsSync, mkdirSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { spawn } from 'node:child_process'
const root = resolve(import.meta.dirname, '../..')
const [checkout, built, out] = process.argv.slice(2, 5).map((arg) => resolve(arg))
const scrollOnly = process.argv.includes('--scroll-only')
mkdirSync(out, { recursive: true })
const project = existsSync(join(checkout, 'src/director/window-view.ts'))
  ? `const {windowBoard}=require(${JSON.stringify(join(checkout, 'src/director/window-view.ts'))})`
  : 'const windowBoard=v=>v.board'
const changes = join(checkout, 'src/director/window-changes.ts')
// An older checkout sends the whole view each time.
const feed = existsSync(changes)
  ? `const feed=require(${JSON.stringify(changes)}).windowFeed(u=>win.webContents.send('view',u))`
  : "const feed={again(){},tell:v=>win.webContents.send('view',v)}"
const source = `
const {app,BrowserWindow,ipcMain}=require('electron')
const {writeFileSync}=require('node:fs')
const {largeBoard}=require(${JSON.stringify(join(root, 'src/director/fixtures/board-speed.ts'))})
${project}
${feed}
app.setPath('userData',${JSON.stringify(join(out, 'profile'))});app.disableHardwareAcceleration()
const wait=ms=>new Promise(r=>setTimeout(r,ms))
const scrollOnly = ${scrollOnly}
const rows = (whose) => Array.from({ length: 80 }, (_, i) => ({ id: whose + '-row-' + i, text: 'Example row ' + i, state: 'open', revision: 1 }))
const board = scrollOnly
  ? { nodes: [{ id:'first', name:'Director', agent:'codex', state:'Idle', depth:0, start:0, ready:true, messages:[] }], areas:[{ id:'own-checklist', name:'Own checklist', checks:rows('own') }] }
  : largeBoard()
board.run='generated-project-one'
for(const n of board.nodes)n.messages.forEach((m,i)=>m.text='MESSAGE['+n.id+']:'+i)
const other=structuredClone(board.nodes[0]);other.id='other-project';other.name='Other project';other.messages=[{from:'You',text:'MESSAGE[other-project]:0'}]
const first={board,folder:'/tmp/generated-project-one',available:['claude'],roles:{director:'',manager:''},theme:'dark',screens:[]}
const second={...first,board:{nodes:[other],areas:[],run:'generated-project-two'},folder:'/tmp/generated-project-two'}
const relayed = {
  ...second,
  remote: { state: 'live', name: 'Example host' },
  board: {
    ...second.board,
    run: 'generated-relay',
    areas: [{
      id: 'relay-checklist',
      name: 'Example checklist',
      checks: rows('relay')
    }]
  }
}
let current=first,win,pending
const snapshot=()=>({...current,board:windowBoard(current),active:current.board.run,tabs:[first,second].map(v=>({id:v.board.run,title:v.folder,folder:v.folder,state:'Idle',agent:'claude',count:0}))})
const publish=()=>{pending??=setTimeout(()=>{pending=undefined;feed.tell(snapshot())},40)}
ipcMain.handle('director',(_,c)=>{
 if(c.action==='view'){const now=snapshot();feed.again();feed.tell(now);return now}
 if(c.action==='pick'){current=c.id===first.board.run?first:second;publish()}
 if(c.action==='relayTest'){current=relayed;publish()}
 if(c.action==='select'){current.selected=c.id;publish()}
 if(c.action==='models')return []
 if(c.action==='sample')return {at:Date.now(),cpu:0,memory:{free:12e9,total:16e9},disk:{free:100e9,total:200e9},agents:[],limits:[],room:4,reason:'',summary:'',miss:{}}
})
app.whenReady().then(async()=>{
 win=new BrowserWindow({width:1440,height:900,useContentSize:true,show:false,webPreferences:{preload:${JSON.stringify(join(built, 'preload.cjs'))},contextIsolation:true,sandbox:true,backgroundThrottling:false}})
 await win.loadFile(${JSON.stringify(join(built, 'ui/index.html'))});win.webContents.debugger.attach('1.3')
 const evaluate=async(expression)=>(await win.webContents.debugger.sendCommand('Runtime.evaluate',{expression,returnByValue:true,awaitPromise:true})).result.value
 const until=async(test)=>{for(let i=0;i<1000;i++){if(await test().catch(()=>false))return;await wait(20)}throw new Error('Chat did not appear')}
 if (!scrollOnly) await until(async()=>await evaluate("document.querySelector('.scroll.messages')?.innerText.includes('MESSAGE[agent-0]:4579')"))
 const cases=[['same project','agent-1',2465,"window.director.command({action:'select',id:'agent-1'})"],['back to largest chat','agent-0',4580,"window.director.command({action:'select',id:'agent-0'})"],['other project tab','other-project',1,"window.director.command({action:'pick',id:'generated-project-two'})"],['from another project to archived chat','agent-12',1,"window.director.command({action:'pick',id:'generated-project-one'}).then(()=>window.director.command({action:'select',id:'agent-12'}))"]]
 const results=[]
 for(const [name,id,count,command] of scrollOnly ? [] : cases){
  await evaluate("window.__switchEmpty=0;window.__switchObserver=new MutationObserver(()=>{const e=document.querySelector('.scroll.messages');if(!e||!e.innerText.trim())window.__switchEmpty++});window.__switchObserver.observe(document.body,{childList:true,subtree:true,characterData:true})")
  const start=performance.now();await evaluate(command)
  const firstText='MESSAGE['+id+']:0',lastText='MESSAGE['+id+']:'+(count-1)
  await until(async()=>await evaluate('(()=>{const e=document.querySelector(".scroll.messages");return !!e&&e.innerText.includes('+JSON.stringify(firstText)+')&&e.innerText.includes('+JSON.stringify(lastText)+')})()'))
  const milliseconds=performance.now()-start
  const empty=await evaluate('window.__switchObserver.disconnect();window.__switchEmpty')
  const shown=await evaluate("document.querySelectorAll('.scroll.messages .pair,.scroll.messages .user').length")
  results.push({name,milliseconds,emptyFrames:empty,messages:shown,expected:count,passed:empty===0&&shown===count})
 }
 await until(()=>evaluate("!!document.querySelector('.am-team .sys')"))
 await evaluate("window.scrollOldStrip = document.querySelector('.am-team .sys'); 0")
 await evaluate("window.director.command({action:'relayTest'})")
 await until(()=>evaluate("!!document.querySelector('[data-item=relay-row-79]')"))
 win.setContentSize(1280, 800)
 await until(()=>evaluate("innerWidth === 1280 && innerHeight === 800"))
 // The pane observer must follow the Computer strip when opening a remote tab replaces it.
 await wait(300)
 const end = (whose) => evaluate(\`(() => {
   const list = document.querySelector('.am-list'), strip = document.querySelector('.am-team .sys')
   const row = document.querySelector('[data-item=\${whose}-row-79]')
   list.scrollTop = list.scrollHeight
   const l = list.getBoundingClientRect(), r = row.getBoundingClientRect()
   const hit = document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2)
   const stripTop = strip.getBoundingClientRect().top
   const reserved = list.closest('.am-team').style.getPropertyValue('--sysh')
   return { listBottom: l.bottom, lastBottom: r.bottom, stripTop, reserved,
     stripReplaced: window.scrollOldStrip !== strip && !window.scrollOldStrip.isConnected,
     hit: row.contains(hit), target: hit?.className,
     passed: l.bottom <= stripTop + 1 && r.top >= l.top - 1 && r.bottom <= l.bottom + 1 && row.contains(hit) }
 })()\`)
 results.push({name:'remote checklist clears the Computer strip',...await end('relay')})
 if (scrollOnly) {
  // Back on the own computer the strip is a new one again.
  await evaluate("window.director.command({action:'pick',id:'generated-project-one'})")
  await until(()=>evaluate("!!document.querySelector('[data-item=own-row-79]')"))
  win.setContentSize(1280, 720)
  await until(()=>evaluate("innerHeight === 720"))
  await wait(300)
  results.push({name:'own checklist after the way back',...await end('own')})
 }
 writeFileSync(${JSON.stringify(join(out, 'result.json'))},JSON.stringify({cases:results},null,2))
 win.destroy();app.exit(results.every(r=>r.passed)?0:1)
}).catch(e=>{writeFileSync(${JSON.stringify(join(out, 'error.txt'))},String(e.stack));console.error(e);app.exit(1)})
`
const entry = join(out, 'driver.cjs')
await build({
  stdin: { contents: source, resolveDir: checkout, sourcefile: 'switch-window.js' },
  outfile: entry,
  bundle: true,
  platform: 'node',
  conditions: ['director-source'],
  external: ['electron']
})
const child = spawn(join(root, 'node_modules/electron/dist/electron'), ['--no-sandbox', entry], {
  stdio: 'inherit',
  env: {
    ...process.env,
    ELECTRON_RUN_AS_NODE: '',
    DIRECTOR_BACKGROUND_LAUNCH: '1',
    DIRECTOR_MAP_ROOT: join(out, 'data'),
    DIRECTOR_MAP_TERMINAL_HOME: out,
    DIRECTOR_MAP_TERMINAL_PATH: '/usr/bin:/bin'
  }
})
process.exitCode = await new Promise((done) => child.on('exit', (code) => done(code ?? 1)))
