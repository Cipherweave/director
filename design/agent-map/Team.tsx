import {useEffect,useLayoutEffect,useRef,useState,type ReactNode} from 'react'
import {Check,ChevronRight,Minus,ListChecks,Network,Bot,Activity,Plus} from 'lucide-react'
import {Button} from '@/components/ui/button'
import {createPortal} from 'react-dom'
import {ClaudeIcon,OpenAIIcon} from '@/components/status-bar/accounts/provider-icons'
import gemini from '@/../../shared/agent-icons/gemini.png'
import type {AgentBoard,AgentNode,MapCheck} from '@/../../shared/agent-map/types'

function Work({text,active}:{text:string;active:boolean}){
 return <span className="am-text">{text}{active&&<span aria-hidden className="am-sweep" data-copy={text}/>}</span>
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
function Row({node,compact,chosen,select,now,animate,remove}:{node:AgentNode;compact:boolean;chosen:boolean;select:(node:AgentNode)=>void;now:number;animate:boolean;remove?:(node:AgentNode)=>void}){
 const [open,setOpen]=useState(false)
 const [ask,setAsk]=useState(false)
 const kept=!!(node as any).kept,closing=!!(node as any).closing,bg=(node as any).bg||0
 const [all,setAll]=useState(false)
 const history=node.steps??[]
 const live=node.state==='Working'
 const done=node.state==='Done'
 const secs=Math.max(0,Math.floor(((node.end??now)-node.start)/1000))
 const time=(secs>=60?Math.floor(secs/60)+'m ':'')+secs%60+'s'
 const [initial]=useState(node.state)
 const last=useRef(node)
 const [swap,setSwap]=useState<{old:AgentNode;at:number}|null>(null)
 useLayoutEffect(()=>{
 const old=last.current
 last.current=node
 if((old.session??0)!==(node.session??0))setSwap({old,at:Date.now()})
 },[node])
 useEffect(()=>{if(!swap)return
 const timer=setTimeout(()=>setSwap(null),1500)
 return ()=>clearTimeout(timer)},[swap])
 const face=(n:AgentNode,current:boolean)=><>
 <span className="am-top"><Logo agent={n.agent}/><strong>{n.name}</strong>
 {n.helper&&<small>View only</small>}
 {!compact&&<small className="am-model">{n.model||n.agent}</small>}
 {n.context!=null&&<small className="am-context" title="Context used"><svg width="14" height="14" viewBox="0 0 16 16"><circle cx="8" cy="8" r="6" fill="none" stroke="var(--border)" strokeWidth="2"/><circle cx="8" cy="8" r="6" fill="none" stroke="currentColor" strokeWidth="2" pathLength="100" strokeDasharray={n.context+' 100'} transform="rotate(-90 8 8)"/></svg>{n.context}%</small>}
 {(n as any).kept&&<small className="am-kept">Always on</small>}
 <span className="am-state">{n.state}</span>
 {!compact&&n.start>0&&<small className="am-clock">{time}</small>}</span>
 {!compact&&(current&&n.parent?<Rolling node={n}/>:<span className="am-roll"><span><Work text={n.line} active={current&&live}/></span></span>)}</>
 return <div className={compact?"am-content am-compact":"am-content"} data-state={node.state} data-new={animate}>
 <div className="am-head">
 <Button className="am-node" variant="ghost-inset" data-agent={node.id} aria-pressed={chosen} data-current={chosen} onClick={()=>select(node)}>
 <span className="am-mark" key={'m'+(swap?.at??0)} data-seat={!!swap&&node.parent===null}>{live?<i className="am-dot"/>:done?<Check className={initial!=='Done'||animate?'am-pop':''} strokeWidth={1.5}/>:['Failed','Stopped','Connection lost'].includes(node.state)?<Minus/>:<i className="am-ring"/>}</span>
 <span className="am-slot" data-swap={swap?(node.parent===null?'magazine':'slide'):undefined}>
 {swap&&<span className="am-old" aria-hidden="true">{face(swap.old,false)}</span>}
 <span className="am-new" key={node.session??0}>{face(node,true)}</span></span>
 </Button>
 {kept&&!closing&&remove&&<Button variant="ghost-inset" size="sm" className="am-remove" aria-expanded={ask} onClick={()=>setAsk(!ask)}>Remove</Button>}
 {history.length>0&&<Button variant="ghost-inset" size="icon-sm" className="am-history" aria-label={'Steps for '+node.name} aria-expanded={open} onClick={()=>setOpen(!open)}><ChevronRight/></Button>}
 </div>
 {kept&&remove&&<Fold open={ask&&!closing}><div className="am-ask"><span>{bg?'This stops its '+bg+' background task'+(bg>1?'s':'')+' and closes '+node.name+'.':'This closes '+node.name+'.'}</span><Button variant="ghost-inset" size="sm" onClick={()=>setAsk(false)}>Keep</Button><Button variant="ghost-inset" size="sm" className="am-go" onClick={()=>{setAsk(false);remove(node)}}>Remove</Button></div></Fold>}
 {history.length>0&&<Fold open={open}>
 {history.length>5&&<Button variant="ghost-inset" size="sm" onClick={()=>setAll(!all)}>{all?'Show latest':'+'+(history.length-5)+' earlier steps'}</Button>}
 {history.slice(all?0:-5).map((step,i)=><div className="am-step" key={history.length-Math.min(history.length,all?history.length:5)+i}><Activity size={16}/><Work text={step} active={false}/></div>)}
 </Fold>}
 </div>
}
function Branch({children,animate,leaving=false}:{children:ReactNode;animate:boolean;leaving?:boolean}){
 const el=useRef<HTMLDivElement>(null)
 useLayoutEffect(()=>{
 const box=el.current
 if(!box||(!animate&&!leaving)||matchMedia('(prefers-reduced-motion:reduce)').matches)return
 const h=box.offsetHeight+'px',clip={overflow:'clip',overflowClipMargin:'24px'}
 const a=leaving?box.animate([{height:h,...clip},{height:h,...clip,offset:.4},{height:'0px',paddingTop:'0px',...clip}],{duration:560,easing:'cubic-bezier(.4,0,.2,1)',fill:'forwards'}):box.animate([{height:'0px',paddingTop:'0px',...clip},{height:h,...clip}],{duration:320,easing:'cubic-bezier(.2,0,0,1)'})
 return ()=>a.cancel()
 },[leaving])
 return <div className="am-branch" ref={el} data-new={animate&&!leaving} data-leaving={leaving||undefined}><svg className="am-arc" width="26" height="20" viewBox="0 0 26 20" aria-hidden="true"><path d="M0.5 0A10 10 0 0 0 10.5 10H14.5A10 10 0 0 1 24.5 20" pathLength={1} fill="none" stroke="currentColor"/></svg>{children}</div>
}
const MODELS=[['claude','Opus 4.7'],['codex','GPT 6.1'],['gemini','Gemini Pro']]
function AddManager({at,close,add}:{at:{right:number;top:number};close:()=>void;add:(m:{name:string;job:string;agent:string;model:string})=>void}){
 const el=useRef<HTMLFormElement>(null)
 const [name,setName]=useState(''),[job,setJob]=useState(''),[pick,setPick]=useState(0)
 useEffect(()=>{el.current?.querySelector('input')?.focus()
 const key=(e:KeyboardEvent)=>{if(e.key==='Escape')close()}
 const down=(e:PointerEvent)=>{const n=e.target as Element;if(!el.current?.contains(n)&&!n.closest('.am-add'))close()}
 addEventListener('keydown',key);addEventListener('pointerdown',down);return ()=>{removeEventListener('keydown',key);removeEventListener('pointerdown',down)}},[])
 const ok=name.trim().length>0
 return createPortal(<form ref={el} className="am-detail am-new-manager" role="dialog" aria-label="New manager" data-in="true" style={{right:`calc(${at.right}px / var(--z,1))`,top:`calc(${at.top}px / var(--z,1))`,transformOrigin:'right top'}} onSubmit={e=>{e.preventDefault();if(!ok)return;add({name:name.trim(),job:job.trim(),agent:MODELS[pick][0],model:MODELS[pick][1]});close()}}>
 <strong>New manager</strong>
 <label><span>Name</span><input value={name} maxLength={24} onChange={e=>setName(e.target.value)} placeholder="Marketing"/></label>
 <label><span>What it looks after</span><textarea value={job} rows={3} maxLength={240} onChange={e=>setJob(e.target.value)} placeholder="Posts and replies on X, every day"/></label>
 <div className="am-models" role="radiogroup" aria-label="Model">{MODELS.map(([agent,model],i)=><button type="button" key={model} role="radio" aria-checked={pick===i} onClick={()=>setPick(i)}><Logo agent={agent}/>{model}</button>)}</div>
 <footer><small>Stays until you remove it.</small><Button type="submit" size="sm" disabled={!ok}>Start</Button></footer>
 </form>,document.body)
}
function Mark({state}:{state:string}){
 return <span className="am-box" role="img" aria-label={state==='done'?'Done':state==='doing'?'In progress':'Not started'}>{state==='doing'?<Building/>:<span className="am-chk" data-done={state==='done'}>{state==='done'&&<Check strokeWidth={2.5}/>}</span>}</span>
}
function Task({item,state,open,onOpen,leaving=false}:{item:any;state:string;open:boolean;onOpen:(item:any,x:number,y:number)=>void;leaving?:boolean}){
 const [initial]=useState(state)
 const el=useRef<HTMLButtonElement>(null)
 useLayoutEffect(()=>{if(!leaving||!el.current||matchMedia('(prefers-reduced-motion:reduce)').matches)return
 const a=el.current.animate([{height:'28px',opacity:1},{height:'28px',opacity:0,offset:.45},{height:'0px',opacity:0}],{duration:460,easing:'cubic-bezier(.4,0,.2,1)',fill:'forwards'});return ()=>a.cancel()},[leaving])
 return <button ref={el} type="button" className={'am-task'+(initial!=='done'&&state==='done'?' am-just':'')} data-state={state} aria-haspopup="dialog" aria-expanded={open} onClick={e=>{const b=e.currentTarget.getBoundingClientRect(),key=e.clientX===0&&e.clientY===0;onOpen(item,key?b.left+40:e.clientX,key?b.bottom:e.clientY)}}><Mark state={state}/><Work text={item.text} active={state==='doing'}/>{item.isNew?<span className="am-new-tag">New</span>:item.when&&state==='done'&&<small>{item.when}</small>}</button>
}
function Detail({item,x,y,close,openAgent,tell}:{item:any;x:number;y:number;close:()=>void;openAgent:()=>void;tell:()=>void}){
 const el=useRef<HTMLDivElement>(null)
 const [at,put]=useState<{left:number;top:number;origin:string}|null>(null)
 useLayoutEffect(()=>{const b=el.current!,z=Number(getComputedStyle(b).zoom)||1,w=b.offsetWidth*z,h=b.offsetHeight*z,fitsRight=x+12+w<innerWidth-8,fitsDown=y+10+h<innerHeight-8
 const left=Math.max(8,Math.min(fitsRight?x+12:x-12-w,innerWidth-w-8))/z,top=(fitsDown?y+10:Math.max(8,Math.min(y-h-10,innerHeight-h-8)))/z
 put({left,top,origin:(fitsRight?'left ':'right ')+(fitsDown?'top':'bottom')})},[item.id,x,y])
 useEffect(()=>{const from=document.activeElement as HTMLElement|null;el.current?.focus({preventScroll:true})
 const key=(e:KeyboardEvent)=>{if(e.key==='Escape'){close();from?.focus({preventScroll:true})}}
 const down=(e:PointerEvent)=>{const n=e.target as Element;if(!el.current?.contains(n)&&!n.closest('.am-task'))close()}
 addEventListener('keydown',key);addEventListener('pointerdown',down);return ()=>{removeEventListener('keydown',key);removeEventListener('pointerdown',down)}},[item.id])
 const d=item.detail
 return createPortal(<div ref={el} key={item.id} className="am-detail scrollbar-sleek" role="dialog" aria-label={item.text} tabIndex={-1} data-in={!!at} style={{left:at?.left??0,top:at?.top??0,transformOrigin:at?.origin,visibility:at?'visible':'hidden'}}>
 <header><Mark state={item.state}/><strong>{item.text}</strong></header>
 <p className="am-meta">{d.meta}</p>
 <p>{d.what}</p>
 <h4>Done when</h4><p>{d.done}</p>
 <h4>Where it stands</h4><p>{d.now}</p>
 <footer>{item.state!=='done'&&<Button variant="ghost" size="sm" onClick={tell}>Tell the Director</Button>}<span style={{flex:1}}/><Button variant="ghost" size="sm" onClick={openAgent}>Open {d.agent}<ChevronRight/></Button></footer>
 </div>,document.body)
}
export function Team({terminal,children,empty,board,selected,select,tell,controls,paused=false,grow=false,add,remove}:{terminal?:boolean;children?:ReactNode;empty?:ReactNode;board:AgentBoard;selected:string;select:(n:AgentNode)=>void;tell:(item:any)=>void;controls?:ReactNode;paused?:boolean;grow?:boolean;add?:(m:{name:string;job:string;agent:string;model:string})=>void;remove?:(n:AgentNode)=>void}){
 const [adding,setAdding]=useState<{right:number;top:number}|null>(null)
 const {nodes,areas}=board
 const [root,...rest]=nodes
 const [now,tick]=useState(Date.now)
 const [fold,toggle]=useState<Record<string,boolean>>({})
 const [initial]=useState(()=>new Set(grow?[]:nodes.map(n=>n.id)))
 const host=useRef<HTMLDivElement>(null)
 const [wide,setWide]=useState(false)
 useEffect(()=>{
 const el=host.current
 if(!el)return
 const observer=new ResizeObserver(([entry])=>setWide(entry.contentRect.width>=860))
 observer.observe(el)
 return ()=>observer.disconnect()
 },[])
 useEffect(()=>{if(paused)return
 const t=setInterval(()=>tick(Date.now()),1000)
 return ()=>clearInterval(t)},[paused])
 const [read,see]=useState<Record<string,boolean>>({})
 const [seen,look]=useState<{item:any;x:number;y:number}|null>(null)
 const waits=nodes.filter(n=>n.state==='Waiting for you').sort((a,b)=>(a.since??a.start)-(b.since??b.start))
 const managers=rest.filter(n=>n.parent===root.id)
 const row=(node:AgentNode,compact=false)=><Row key={node.id} node={node} chosen={selected===node.id} compact={compact} now={now} animate={!initial.has(node.id)} select={select} remove={remove}/>
 function manager(n:AgentNode){
 const children=rest.filter(c=>c.parent===n.id)
 const dense=children.length>4
 const done=dense?children.filter(c=>c.state==='Done'):[]
 const branch=(c:AgentNode)=><Branch key={c.id} leaving={c.retired||!!('leaving' in c&&c.leaving)} animate={!initial.has(c.id)}>{row(c,dense)}</Branch>
 return <Branch key={n.id} leaving={n.retired||!!('leaving' in n&&n.leaving)} animate={!initial.has(n.id)}>{row(n)}
 {children.length>0&&<div className="am-children">{children.filter(c=>!done.includes(c)).map(branch)}
 {done.length>0&&<><Button variant="ghost-inset" size="sm" className="am-finished" aria-expanded={!!fold[n.id]} onClick={()=>toggle({...fold,[n.id]:!fold[n.id]})}><ChevronRight/>{done.length} done</Button><Fold open={!!fold[n.id]}>{done.map(branch)}</Fold></>}
 </div>}</Branch>
 }
 const place=useRef(new Map<string,number>())
 const spots=place.current
 for(const id of [...spots.keys()])if(!managers.some(m=>m.id===id))spots.delete(id)
 for(const m of managers)if(!spots.has(m.id)){const n=[0,1].map(c=>[...spots.values()].filter(v=>v===c).length);spots.set(m.id,n[1]<n[0]?1:0)}
 const cols=wide?[0,1].map(c=>managers.filter(m=>spots.get(m.id)===c)):[managers]
 const pair=cols.length===2&&cols.every(c=>c.length>0)
 const checks=areas.flatMap(a=>a.checks)
 const working=(c:MapCheck)=>c.state==='doing'||(c.state!=='done'&&nodes.some(n=>n.id===c.assignee&&n.state==='Working'))
 return <div className={terminal?"am-team terminal-mode":"am-team"} data-paused={paused} ref={host}>
 <div inert={terminal} className="am-toolbar"><Network size={16}/><strong>Agent map</strong><small>{nodes.length}</small><span style={{flex:1}}/>
 {waits.length>0&&<Button variant="ghost" size="sm" className="am-wait" onClick={()=>select(waits[0])}>{waits.length} waiting for you</Button>}
 {add&&<Button variant="ghost" size="sm" className="am-add" aria-label="Add a manager" aria-haspopup="dialog" aria-expanded={!!adding} onClick={e=>{const b=e.currentTarget.getBoundingClientRect();setAdding(adding?null:{right:Math.max(8,innerWidth-b.right),top:b.bottom+6})}}><Plus/><span>Manager</span></Button>}{controls}
 {adding&&add&&<AddManager at={adding} close={()=>setAdding(null)} add={add}/>}</div>
 {terminal&&<div className="terminal-note">Showing {root?.name||"Director"}&apos;s team</div>}<div inert={terminal} className="am-scroll scrollbar-sleek">
 <div className="am-tree scrollbar-sleek" onKeyDown={e=>{
 const buttons=Array.from(e.currentTarget.querySelectorAll<HTMLButtonElement>('[data-agent]')).filter(b=>!b.closest('[inert]'))
 const i=buttons.indexOf(e.target as HTMLButtonElement)
 if(i<0)return
 const j=({ArrowDown:i+1,ArrowRight:i+1,ArrowUp:i-1,ArrowLeft:i-1,Home:0,End:buttons.length-1} as Record<string,number>)[e.key]
 if(j!==undefined){e.preventDefault();buttons[Math.max(0,Math.min(j,buttons.length-1))]?.focus()}
 }}>
 <div className="am-root" data-alone={managers.every(m=>m.retired)}>{root?row(root):empty??<span className="muted">Your team appears here</span>}</div>
 {managers.length>0&&<div className="am-columns" data-pair={pair}>{cols.map((c,i)=><div key={i}>{c.map(manager)}</div>)}</div>}
 </div>
 <div className="am-list scrollbar-sleek"><div className="am-title"><ListChecks size={16}/><strong>Checklist</strong><small>{checks.some(c=>c.state!=='done')?checks.filter(c=>c.state!=='done').length+' open':'All done'}</small></div>
 {(()=>{const open=fold.done??false,groups=areas.map(area=>({area,old:(area.checks as any[]).filter(c=>c.filed).sort((a,b)=>b.at-a.at)})).filter(g=>g.old.length),all=groups.flatMap(g=>g.old),fresh=(c:any)=>c.fresh&&!read[c.id],news=all.filter(fresh).length
 return <div className="am-history-list"><Button variant="ghost-inset" className="am-area" aria-expanded={open} onClick={()=>toggle({...fold,done:!open})}><ChevronRight/><span className="am-box"><Check strokeWidth={1.75}/></span><strong>Done</strong>{news>0&&<span className="am-new-tag" key={'n'+news}>{news} new</span>}<small key={all.length} className="am-tick">{all.length}</small></Button>
 <Fold open={open}>{groups.map(({area,old})=>{const key='done:'+area.id,show=fold[key]??true,n=old.filter(fresh).length
 return <div key={key}><Button variant="ghost-inset" className="am-area am-sub" aria-expanded={show} onClick={()=>toggle({...fold,[key]:!show})}><ChevronRight/><strong>{area.name}</strong>{n>0&&!show&&<span className="am-new-tag">{n} new</span>}<small>{old.length}</small></Button>
 <Fold open={show}>{old.map(item=><Task key={item.id} item={{...item,isNew:fresh(item)}} state="done" open={seen?.item.id===item.id} onOpen={(item,x,y)=>{see({...read,[item.id]:true});look(seen?.item.id===item.id?null:{item,x,y})}}/>)}</Fold></div>})}</Fold></div>})()}
 {areas.map((area,i)=>{
 const name=nodes.find(n=>n.id===area.manager)?.name??area.name
 const key='area:'+area.id
 const open=fold[key]??i===0
 const here=area.checks.filter((c:any)=>!c.filed)
 if(!here.length&&!nodes.some(n=>n.id===area.manager))return null
 return <div key={key}><Button variant="ghost-inset" className="am-area" aria-expanded={open} onClick={()=>toggle({...fold,[key]:!open})}>
 <ChevronRight/><span className="am-box">{area.checks.some(working)?<Building/>:<svg className="am-idle" viewBox="0 0 16 16" fill="currentColor" aria-hidden="true"><rect x="1" y="9" width="6" height="6" rx="1"/><rect x="9" y="9" width="6" height="6" rx="1"/><rect x="1" y="1" width="6" height="6" rx="1"/><rect x="9" y="1" width="6" height="6" rx="1"/></svg>}</span><strong>{name}</strong>{!area.manager&&<small>Manager not started</small>}<small>{here.filter(c=>c.state!=='done').length}</small></Button>
 <Fold open={open}>{here.map((item:any)=><Task key={item.id} item={item} leaving={item.filing} state={item.state==='done'?'done':working(item)?'doing':'open'} open={seen?.item.id===item.id} onOpen={(item,x,y)=>look(seen?.item.id===item.id?null:{item,x,y})}/>)}</Fold></div>
 })}
 {seen&&(()=>{const item=checks.find(c=>c.id===seen.item.id)??seen.item;return <Detail item={{...item,state:item.state==='done'?'done':working(item)?'doing':'open'}} x={seen.x} y={seen.y} close={()=>look(null)} openAgent={()=>{const n=nodes.find(n=>n.name===item.detail.agent);if(n)select(n);look(null)}} tell={()=>{tell(item);look(null)}}/>})()}
 </div></div>{children}</div>
}
