// Hidden renderer checks of paging, search and history consumers. Generated text only.
import { build } from 'esbuild'
import { mkdirSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { spawn } from 'node:child_process'

const root = resolve(import.meta.dirname, '../..')
const [built, out] = process.argv.slice(2).map((p) => resolve(p))
mkdirSync(out, { recursive: true })
const modulePath = (name) => JSON.stringify(join(root, 'src/director', name))
const source = `
const {app,BrowserWindow,ipcMain}=require('electron')
const {writeFileSync}=require('node:fs')
const {largeBoard}=require(${modulePath('fixtures/board-speed.ts')})
const {windowBoard}=require(${modulePath('window-view.ts')})
const {windowFeed}=require(${modulePath('window-changes.ts')})
const {phoneView}=require(${modulePath('phone-view.ts')})
const {cleanView}=require(${modulePath('remote-rules.ts')})
const {renderView}=require(${modulePath('tab-state.ts')})
const {jobOf}=require(${modulePath('readback.ts')})
app.setPath('userData',${JSON.stringify(join(out, 'profile'))})
app.disableHardwareAcceleration()
const wait=ms=>new Promise(r=>setTimeout(r,ms))
const board=largeBoard()
for(const n of board.nodes) n.messages.forEach((m,i)=>m.text='Generated message '+i+' of '+n.id)
board.nodes[0].messages[0].text='EARLIEST_GENERATED_SEARCH_MARKER'
const view={board,folder:'/tmp/generated-paging-folder',available:['claude'],roles:{director:'',manager:''},theme:'dark',tabs:[],screens:[]}
const selected=board.nodes[0]
let win
const feed=windowFeed(u=>win.webContents.send('view',u))
const tell=()=>{const now={...view,board:windowBoard(view)};feed.tell(now);return now}
const remote=cleanView(renderView({view,host:{active:()=>false,changing:()=>false}},[],board.run,[],undefined))
const phone=phoneView(view,selected.id)
const result={
 firstMessage:{test:'actual renderer scroll to oldest message',passed:false},
 search:{test:'Electron findInPage before loading older pages',passed:false},
 reload:{test:'source jobOf remains complete; renderer reload is checked separately',sourceJobRetained:jobOf(board.nodes[1])==='Generated message 0 of agent-1'},
 phone:{test:'real phoneView on the source board',messages:phone.chat.messages.length,firstMessagePresent:phone.chat.messages.some(m=>m.text===selected.messages[0].text),passed:phone.chat.messages.length===60&&JSON.stringify(phone.chat.messages.map(m=>m.text))===JSON.stringify(selected.messages.slice(-60).map(m=>m.text))},
 secondComputer:{test:'real renderView default and cleanView, as remote-deck publishes',messages:remote.board.nodes[0].messages.length,passed:remote.board.nodes[0].messages.length===4580&&remote.board.nodes[0].messages[0].text===selected.messages[0].text},
 scrollAnchor:{test:'same visible message stays at the same viewport coordinate after prepend',passed:false}
}
ipcMain.handle('director',(_,c)=>{
 if(c.action==='view'){feed.again();return tell()}
 if(c.action==='models')return []
 if(c.action==='sample')return {at:Date.now(),cpu:0,memory:{free:12e9,total:16e9},disk:{free:100e9,total:200e9},agents:[],limits:[],room:4,reason:'',summary:'',miss:{}}
})
app.whenReady().then(async()=>{
 win=new BrowserWindow({width:1440,height:900,useContentSize:true,show:false,webPreferences:{preload:${JSON.stringify(join(built, 'preload.cjs'))},contextIsolation:true,sandbox:true,backgroundThrottling:false}})
 await win.loadFile(${JSON.stringify(join(built, 'ui/index.html'))})
 win.webContents.debugger.attach('1.3')
 const cdp=(m,p)=>win.webContents.debugger.sendCommand(m,p)
 const evaluate=async(expression)=>(await cdp('Runtime.evaluate',{expression,returnByValue:true})).result.value
 const count=()=>evaluate("document.querySelectorAll('.scroll.messages .pair,.scroll.messages .user').length")
 const until=async(test)=>{for(let i=0;i<200;i++){if(await test().catch(()=>false))return;await wait(50)}throw new Error('Renderer check timed out')}
 await until(async()=>await count()===4580)
 const find=(text='EARLIEST_GENERATED_SEARCH_MARKER')=>new Promise(resolve=>{
  const found=(_,r)=>{if(r.finalUpdate){win.webContents.removeListener('found-in-page',found);win.webContents.stopFindInPage('clearSelection');resolve(r.matches)}}
  win.webContents.on('found-in-page',found)
  win.webContents.findInPage(text)
 })
 result.search.matchesBeforeLoading=await find()
 result.search.matchesOtherMessages=await find('Generated message')
 result.search.passed=result.search.matchesBeforeLoading>0&&result.search.matchesOtherMessages===4579
 await cdp('Input.dispatchMouseEvent',{type:'mouseWheel',x:250,y:200,deltaX:0,deltaY:-600})
 await evaluate("(()=>{const e=document.querySelector('.scroll.messages');e.scrollTop=1200;e.dispatchEvent(new Event('scroll'))})()")
 await wait(200)
 const beforeTop=await evaluate("document.querySelector('.scroll.messages').scrollTop")
 selected.line='Generated unchanged-chat update'
 tell()
 await wait(1500)
 const afterTop=await evaluate("document.querySelector('.scroll.messages').scrollTop")
 result.scrollAnchor.test='scroll position stays fixed when a new board update keeps the same chat'
 result.scrollAnchor.deltaPixels=afterTop-beforeTop
 result.scrollAnchor.passed=Math.abs(result.scrollAnchor.deltaPixels)<=2
 await evaluate("document.querySelector('.scroll.messages').scrollTop=0")
 result.firstMessage.passed=await evaluate("document.querySelector('.scroll.messages').innerText.includes('EARLIEST_GENERATED_SEARCH_MARKER')")
 result.firstMessage.messages=await count()
 result.search.matchesAfterLoading=await find()
 await new Promise(resolve=>{win.webContents.once('did-finish-load',resolve);win.webContents.reload()})
 await until(async()=>await count()===4580)
 result.reload.matchesAfterWindowReload=await find()
 result.reload.matchesOtherMessages=await find('Generated message')
 result.reload.passed=result.reload.sourceJobRetained&&result.reload.matchesAfterWindowReload>0&&result.reload.matchesOtherMessages===4579
 const shot=await cdp('Page.captureScreenshot',{format:'png'})
 writeFileSync(${JSON.stringify(join(out, 'window.png'))},Buffer.from(shot.data,'base64'))
 writeFileSync(${JSON.stringify(join(out, 'result.json'))},JSON.stringify(result,null,2))
 const failed=!result.search.passed||!result.firstMessage.passed||!result.scrollAnchor.passed||!result.secondComputer.passed||!result.reload.passed||!result.phone.passed
 win.destroy();app.exit(failed?1:0)
}).catch(e=>{writeFileSync(${JSON.stringify(join(out, 'error.txt'))},String(e.stack));console.error(e);app.exit(1)})
`
const entry = join(out, 'driver.cjs')
await build({
  stdin: { contents: source, resolveDir: root, sourcefile: 'paging-window.js' },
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
