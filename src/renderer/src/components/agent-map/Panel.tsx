import {useSplit} from './splits'
import {useEffect,useState,useRef,lazy,Suspense} from 'react'
import {Plus,X} from 'lucide-react'
import {Button} from '@/components/ui/button'
import {ResizeHandle} from '@/components/pane-resize/PaneSplitResizeHandle'
import {useAppStoreKey} from '@/store/use-app-store-keys'
import type {AgentBoard,AgentNode,MapCheck} from '../../../../shared/agent-map/types'
import {Team} from './Team'
import {toggleAgentMap} from './switch'
import {launchDirector,openNode,readMap,readPin,setCheck,type Pin} from './service'
import './team.css'

const Director=lazy(()=>import('./Director'))
function withSteps(next:AgentBoard,old:AgentBoard|null){
 const last=new Map(old?.nodes.map(n=>[n.id,n]))
 return {...next,nodes:next.nodes.map(n=>{
 const previous=last.get(n.id)
 if(!previous)return n
 const steps=previous.steps??[]
 return {...n,steps:n.line===previous.line?steps:[...steps,previous.line].slice(-100)}
 })}
}
function Board({pin,close,leave}:{pin:Pin;close:React.ReactNode;leave:()=>void}){
 const [board,show]=useState<AgentBoard|null>(null)
 const [selected,select]=useState('')
 const [error,fail]=useState('')
 const [offline,lost]=useState(false)
 const [revision,refresh]=useState(0)
 const pending=useRef(new Set<string>())
 useEffect(()=>{
 let disposed=false
 let timer:ReturnType<typeof setTimeout>
 async function read(){
 try{
 const data=await readMap(pin)
 if(!disposed){show(prev=>withSteps(data,prev));lost(false)}
 }catch{if(!disposed)lost(true)}
 if(!disposed)timer=setTimeout(read,3000)
 }
 void read()
 return ()=>{disposed=true;clearTimeout(timer)}
 },[pin,revision])
 async function check(item:MapCheck){
 if(pending.current.has(item.id))return
 pending.current.add(item.id)
 fail('')
 try{await setCheck(pin,item)}catch(e){fail(String(e))}
 finally{pending.current.delete(item.id);refresh(r=>r+1)}
 }
 function pick(n:AgentNode){
 select(n.id)
 openNode(pin,n)
 if(window.matchMedia('(max-width:760px)').matches)toggleAgentMap()
 }
 const controls=<><Button variant="ghost-inset" size="icon-sm" aria-label="New run" title="New run" onClick={leave}><Plus/></Button>{close}</>
 return <>
 {offline&&<div role="status" className="px-3 text-sm">Connection lost. Retrying…</div>}
 {error&&<div role="alert" className="px-3 text-sm">{error}</div>}
 {board?<Team board={board} selected={selected||board.nodes[0].id} select={pick} onCheck={item=>void check(item)} paused={offline} controls={controls}/>:<div className="flex items-center justify-end">{!offline&&'Loading…'}{controls}</div>}
 </>
}
export default function Panel(){
 const [pin,setPin]=useState(readPin)
 const [form,setForm]=useState(false)
 const [busy,setBusy]=useState(false)
 const [error,fail]=useState('')
 const workspace=useAppStoreKey('activeWorktreeId')
 const chat=useSplit('chat')
 const close=<Button variant="ghost-inset" size="icon-sm" aria-label="Close agent map" onClick={toggleAgentMap}><X/></Button>
 return <>
 <ResizeHandle direction="horizontal" gutter {...chat}/>
 <aside className="agent-map-panel" style={{flex:1-chat.ratio}}>
 {error&&<div className="p-2 text-sm" role="alert">{error}</div>}
 {pin&&!form?<Board key={pin.run} pin={pin} close={close} leave={()=>setForm(true)}/>:<>
 <div className="flex items-center justify-end">{form&&<Button variant="ghost" disabled={busy} onClick={()=>setForm(false)}>Cancel</Button>}{close}</div>
 {!form?<div className="m-auto flex flex-col items-center gap-3 text-sm"><p>Start a run to see your team and checklist.</p><Button onClick={()=>setForm(true)}>Start a Director</Button></div>:workspace?<Suspense fallback={null}><Director workspace={workspace} busy={busy} start={(agent,model,goal)=>{
 setBusy(true);fail('')
 void launchDirector(workspace,agent,model,goal,next=>{
 localStorage.setItem('agentMap.pin',JSON.stringify(next))
 setPin(next);setForm(false)
 }).catch(e=>fail(String(e))).finally(()=>setBusy(false))
 }}/></Suspense>:<p>Open a workspace to start.</p>}
 </>}
 </aside></>
}
