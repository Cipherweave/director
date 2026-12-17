import {ResizeHandle} from '../pane-resize/PaneSplitResizeHandle'
import {useStacked,useSplit} from './splits'
import {useLayoutEffect,useEffect,useRef,useState,type ReactNode} from 'react'
import {Check,ChevronRight,Minus,ListChecks,Network,Bot,Activity} from 'lucide-react'
import {Button} from '@/components/ui/button'
import {Checkbox} from '@/components/ui/checkbox'
import {ClaudeIcon,OpenAIIcon} from '@/components/status-bar/accounts/provider-icons'
import gemini from '../../../../shared/agent-icons/gemini.png'
import type {AgentBoard,AgentNode,MapCheck} from '../../../../shared/agent-map/types'

function Work({text,active}:{text:string;active:boolean}){
 return <span className="am-text" title={text}>{text}{active&&<span aria-hidden className="am-sweep" data-copy={text}/>}</span>
}
function Rolling({node}:{node:AgentNode}){
 const [slot,set]=useState({text:node.line,previous:'',at:Date.now()})
 useEffect(()=>{
 if(slot.text===node.line)return
 const timer=setTimeout(()=>set({previous:slot.text,text:node.line,at:Date.now()}),Math.max(0,600-Date.now()+slot.at))
 return ()=>clearTimeout(timer)
 },[node.line,slot])
 return <span className="am-roll">
 {slot.previous&&<span key={'out'+slot.at} aria-hidden className="am-out">{slot.previous}</span>}
 <span key={slot.at} className={slot.previous?'am-in':''}><Work text={slot.text} active={node.state==='Working'}/></span></span>
}
function Building(){
 return <svg className="am-build" width="16" height="16" viewBox="0 0 16 16" aria-hidden="true">
 {[0,1,2,3].map(i=><rect key={i} x={1+i%2*8} y={9-Math.floor(i/2)*8} width="6" height="6" rx="1" fill="currentColor" style={{animationDelay:i*0.26+'s'}}/>)}
 </svg>
}
function Fold({open,children}:{open:boolean;children:ReactNode}){
 return <div className="am-fold" data-open={open} inert={!open}><div>{children}</div></div>
}
function Logo({agent}:{agent:string}){
 if(agent==='claude')return <ClaudeIcon size={16}/>
 if(agent==='codex'||agent==='openai')return <OpenAIIcon size={16}/>
 if(agent==='gemini')return <img width={16} height={16} alt="Google" src={gemini}/>
 return <Bot size={16}/>
}
function Row({node,compact,chosen,select,now,animate,branch}:{branch?:{open:boolean;toggle:()=>void};node:AgentNode;compact:boolean;chosen:boolean;select:(node:AgentNode)=>void;now:number;animate:boolean}){
 const [open,setOpen]=useState(false)
 const [all,setAll]=useState(false)
 const history=node.steps??[]
 const live=node.state==='Working'
 const done=node.state==='Done'
 const secs=Math.max(0,Math.floor(((node.end??now)-node.start)/1000))
 const time=(secs>=60?Math.floor(secs/60)+'m ':'')+secs%60+'s'
 const [initial]=useState(node.state)
 return <div className={compact?"am-content am-compact":"am-content"} data-state={node.state} data-new={animate}>
 <div className="am-head">
 <Button className="am-node" variant="ghost-inset" data-agent={node.id} aria-pressed={chosen} data-current={chosen} title={[node.name,node.agent,node.model,node.line,node.state].join(' · ')} onClick={()=>select(node)}>
 <span className="am-top">
 <span className="am-mark">{live?<i className="am-dot"/>:done?<Check className={initial!=='Done'||animate?'am-pop':''} strokeWidth={1.5}/>:['Failed','Stopped','Connection lost'].includes(node.state)?<Minus/>:<i className="am-ring"/>}</span>
 <Logo agent={node.agent}/><strong>{node.name}</strong>
 {node.helper&&<small>View only</small>}
 {!compact&&<small className="am-model">{node.model||node.agent}</small>}
 <span className="am-state">{node.state}</span>
 {!compact&&node.start>0&&<small className="am-clock">{time}</small>}
 </span>
 {!compact&&<Rolling node={node}/>}
 </Button>
 {branch&&<Button variant="ghost-inset" size="icon-sm" className="am-collapse" aria-label={"Helpers for "+node.name} aria-expanded={branch.open} onClick={branch.toggle}><ChevronRight/></Button>}
 {history.length>0&&<Button variant="ghost-inset" size="icon-sm" className="am-history" aria-label={'Steps for '+node.name} aria-expanded={open} onClick={()=>setOpen(!open)}><ChevronRight/></Button>}
 </div>
 {history.length>0&&<Fold open={open}>
 {history.length>5&&<Button variant="ghost-inset" size="sm" onClick={()=>setAll(!all)}>{all?'Show latest':'+'+(history.length-5)+' earlier steps'}</Button>}
 {history.slice(all?0:-5).map((step,i)=><div className="am-step" key={history.length-Math.min(history.length,all?history.length:5)+i}><Activity size={16}/><Work text={step} active={false}/></div>)}
 </Fold>}
 </div>
}
function Branch({children,animate}:{children:ReactNode;animate:boolean}){
 return <div className="am-branch" data-new={animate}><svg className="am-arc" width="26" height="20" viewBox="0 0 26 20" aria-hidden="true"><path d="M0.5 0A10 10 0 0 0 10.5 10H14.5A10 10 0 0 1 24.5 20" pathLength={1} fill="none" stroke="currentColor"/></svg>{children}</div>
}
function Task({item,working,onCheck}:{item:MapCheck;working:boolean;onCheck:(item:MapCheck)=>void}){
 const [initial]=useState(item.state)
 return <label className="am-task"><span className="am-box"><Checkbox aria-label={item.text} checked={item.state==='done'} className={initial!=='done'&&item.state==='done'?'am-pop':''} onCheckedChange={()=>onCheck(item)}/>{working&&<Building/>}</span><Work text={item.text} active={working}/></label>
}
export function Team({board,selected,select,onCheck,controls,paused=false,grow=false}:{board:AgentBoard;selected:string;select:(n:AgentNode)=>void;onCheck:(item:MapCheck)=>void;controls?:ReactNode;paused?:boolean;grow?:boolean}){
 const {nodes,areas}=board
 const [root,...rest]=nodes
 const [now,tick]=useState(Date.now)
 const [fold,toggle]=useState<Record<string,boolean>>({})
 const [initial]=useState(()=>new Set(grow?[]:nodes.map(n=>n.id)))
 const host=useRef<HTMLDivElement>(null)
 const stack=useStacked()
 const split=useSplit(stack?'stack':'map')
 const [wide,setWide]=useState(false)
 useLayoutEffect(()=>{
 const el=host.current
 if(!el)return
 function measure(){
 if(!el)return
 el.closest<HTMLElement>('.am-team')?.style.setProperty('--hair',1/window.devicePixelRatio+'px')
 const tops=el.querySelectorAll<HTMLElement>('.am-branch .am-top')
 let minimum=0
 for(const top of tops){
 const fields=Array.from(top.children).slice(1)
 const width=fields.reduce((total,field)=>total+Math.max(field.scrollWidth,field.getBoundingClientRect().width),0)
 minimum=Math.max(minimum,width+8*(fields.length-1)+(top.closest('.am-children')?68:44))
 }
 setWide(el.clientWidth>=Math.max(780,2*minimum+96))
 }
 measure()
 const observer=new ResizeObserver(measure)
 window.addEventListener('resize',measure)
 observer.observe(el)
 return ()=>{observer.disconnect();window.removeEventListener('resize',measure)}
 },[nodes])
 useEffect(()=>{if(paused)return
 const t=setInterval(()=>tick(Date.now()),1000)
 return ()=>clearInterval(t)},[paused])
 const waits=nodes.filter(n=>n.state==='Waiting for you').sort((a,b)=>(a.since??a.start)-(b.since??b.start))
 const managers=rest.filter(n=>n.parent===root.id)
 const row=(node:AgentNode,compact=false,branch?:{open:boolean;toggle:()=>void})=><Row branch={branch} key={node.id} node={node} chosen={selected===node.id} compact={compact} now={now} animate={!initial.has(node.id)} select={select}/>
 function manager(n:AgentNode){
 const children=rest.filter(c=>c.parent===n.id)
 const dense=children.length>4
 const done=dense?children.filter(c=>c.state==='Done'):[]
 const branch=(c:AgentNode)=><Branch key={c.id} animate={!initial.has(c.id)}>{row(c,dense)}</Branch>
 const k='manager:'+n.id
 const open=fold[k]??true
 return <Branch key={n.id} animate={!initial.has(n.id)}>{row(n,false,children.length?{open,toggle:()=>toggle({...fold,[k]:!open})}:undefined)}
 {children.length>0&&<div className="am-children"><Fold open={open}>{children.filter(c=>!done.includes(c)).map(branch)}
 {done.length>0&&<><Button variant="ghost-inset" size="sm" className="am-finished" aria-expanded={!!fold[n.id]} onClick={()=>toggle({...fold,[n.id]:!fold[n.id]})}><ChevronRight/>{done.length} done</Button><Fold open={!!fold[n.id]}>{done.map(branch)}</Fold></>}
 </Fold></div>}</Branch>
 }
 const columns=wide&&managers.length>1?2:1
 const checks=areas.flatMap(a=>a.checks)
 const working=(c:MapCheck)=>c.state==='doing'||(c.state!=='done'&&nodes.some(n=>n.id===c.assignee&&n.state==='Working'))
 return <div className="am-team" data-paused={paused} data-stack={stack}>
 <div className="am-map" style={{flex:split.ratio}} ref={host}>
 <div className="am-toolbar"><Network size={16}/><strong>Agent map</strong><small>{nodes.length}</small><span style={{flex:1}}/>
 {waits.length>0&&<Button variant="ghost" size="sm" className="am-wait" onClick={()=>select(waits[0])}>{waits.length} waiting for you</Button>}{controls}</div>

 <div className="am-tree scrollbar-sleek" onKeyDown={e=>{
 const buttons=Array.from(e.currentTarget.querySelectorAll<HTMLButtonElement>('[data-agent]')).filter(b=>!b.closest('[inert]'))
 const i=buttons.indexOf(e.target as HTMLButtonElement)
 if(i<0)return
 const j=({ArrowDown:i+1,ArrowRight:i+1,ArrowUp:i-1,ArrowLeft:i-1,Home:0,End:buttons.length-1} as Record<string,number>)[e.key]
 if(j!==undefined){e.preventDefault();buttons[Math.max(0,Math.min(j,buttons.length-1))]?.focus()}
 }}>
 <div className="am-root">{row(root)}</div>
 {managers.length>0&&<div className="am-columns" data-pair={columns===2}>{Array.from({length:columns},(_,i)=><div key={i}>{managers.filter((_,j)=>j%columns===i).map(manager)}</div>)}</div>}
 </div>
 </div>
 <ResizeHandle direction={stack?'vertical':'horizontal'} gutter {...split}/>
 <div className="am-list scrollbar-sleek" style={{flex:1-split.ratio}}><div className="am-title"><ListChecks size={16}/><strong>Checklist</strong><small>{checks.filter(c=>c.state==='done').length} of {checks.length} done</small></div>
 {areas.map((area,i)=>{
 const name=nodes.find(n=>n.id===area.manager)?.name??area.name
 const key='area:'+area.id
 const open=fold[key]??i===0
 return <div key={key}><Button variant="ghost-inset" className="am-area" aria-expanded={open} onClick={()=>toggle({...fold,[key]:!open})}>
 <ChevronRight/><span className="am-box">{area.checks.some(working)&&<Building/>}</span><strong>{name}</strong>{!area.manager&&<small>Manager not started</small>}<small>{area.checks.filter(c=>c.state==='done').length} / {area.checks.length}</small></Button>
 <Fold open={open}>{area.checks.map(item=><Task key={item.id} item={item} working={working(item)} onCheck={onCheck}/>)}</Fold></div>
 })}
 </div></div>
}
