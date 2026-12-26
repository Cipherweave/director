// Compare generated-chat switches in two hidden builds. Run once per checkout/build pair.
import { build } from 'esbuild'
import { existsSync, mkdirSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { spawn } from 'node:child_process'
const root = resolve(import.meta.dirname, '../..')
const [checkout, built, out] = process.argv.slice(2).map(resolve)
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
const board=largeBoard();board.run='generated-project-one'
for(const n of board.nodes)n.messages.forEach((m,i)=>m.text='MESSAGE['+n.id+']:'+i)
const other=structuredClone(board.nodes[0]);other.id='other-project';other.name='Other project';other.messages=[{from:'You',text:'MESSAGE[other-project]:0'}]
const first={board,folder:'/tmp/generated-project-one',available:['claude'],roles:{director:'',manager:''},theme:'dark',screens:[]}
const second={...first,board:{nodes:[other],areas:[],run:'generated-project-two'},folder:'/tmp/generated-project-two'}
let current=first,win,pending
const snapshot=()=>({...current,board:windowBoard(current),active:current.board.run,tabs:[first,second].map(v=>({id:v.board.run,title:v.folder,folder:v.folder,state:'Idle',agent:'claude',count:0}))})
const publish=()=>{pending??=setTimeout(()=>{pending=undefined;feed.tell(snapshot())},40)}
ipcMain.handle('director',(_,c)=>{
 if(c.action==='view'){const now=snapshot();feed.again();feed.tell(now);return now}
 if(c.action==='pick'){current=c.id===first.board.run?first:second;publish()}
 if(c.action==='select'){current.selected=c.id;publish()}
 if(c.action==='models')return []
 if(c.action==='sample')return {at:Date.now(),cpu:0,memory:{free:12e9,total:16e9},disk:{free:100e9,total:200e9},agents:[],limits:[],room:4,reason:'',summary:'',miss:{}}
})
app.whenReady().then(async()=>{
 win=new BrowserWindow({width:1440,height:900,useContentSize:true,show:false,webPreferences:{preload:${JSON.stringify(join(built, 'preload.cjs'))},contextIsolation:true,sandbox:true,backgroundThrottling:false}})
 await win.loadFile(${JSON.stringify(join(built, 'ui/index.html'))});win.webContents.debugger.attach('1.3')
 const evaluate=async(expression)=>(await win.webContents.debugger.sendCommand('Runtime.evaluate',{expression,returnByValue:true,awaitPromise:true})).result.value
 const until=async(test)=>{for(let i=0;i<1000;i++){if(await test().catch(()=>false))return;await wait(20)}throw new Error('Chat did not appear')}
 await until(async()=>await evaluate("document.querySelector('.scroll.messages')?.innerText.includes('MESSAGE[agent-0]:4579')"))
 const cases=[['same project','agent-1',2465,"window.director.command({action:'select',id:'agent-1'})"],['back to largest chat','agent-0',4580,"window.director.command({action:'select',id:'agent-0'})"],['other project tab','other-project',1,"window.director.command({action:'pick',id:'generated-project-two'})"],['from another project to archived chat','agent-12',1,"window.director.command({action:'pick',id:'generated-project-one'}).then(()=>window.director.command({action:'select',id:'agent-12'}))"]]
 const results=[]
 for(const [name,id,count,command] of cases){
  await evaluate("window.__switchEmpty=0;window.__switchObserver=new MutationObserver(()=>{const e=document.querySelector('.scroll.messages');if(!e||!e.innerText.trim())window.__switchEmpty++});window.__switchObserver.observe(document.body,{childList:true,subtree:true,characterData:true})")
  const start=performance.now();await evaluate(command)
  const firstText='MESSAGE['+id+']:0',lastText='MESSAGE['+id+']:'+(count-1)
  await until(async()=>await evaluate('(()=>{const e=document.querySelector(".scroll.messages");return !!e&&e.innerText.includes('+JSON.stringify(firstText)+')&&e.innerText.includes('+JSON.stringify(lastText)+')})()'))
  const milliseconds=performance.now()-start
  const empty=await evaluate('window.__switchObserver.disconnect();window.__switchEmpty')
  const shown=await evaluate("document.querySelectorAll('.scroll.messages .pair,.scroll.messages .user').length")
  results.push({name,milliseconds,emptyFrames:empty,messages:shown,expected:count,passed:empty===0&&shown===count})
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
