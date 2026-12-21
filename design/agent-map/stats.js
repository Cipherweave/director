(()=>{const NS="http://www.w3.org/2000/svg";
const el=(t,c,x)=>{const n=document.createElement(t);if(c)n.className=c;if(x!=null)n.textContent=x;return n};
const sv=(t,a)=>{const n=document.createElementNS(NS,t);for(const k in a)n.setAttribute(k,a[k]);return n};
const walk=(base,amp,n,seed,trend=0)=>{let s=seed,o=[],v=0;for(let i=0;i<n;i++){s=(s*16807)%2147483647;v=v*.82+((s/2147483647)-.5)*amp;o.push(Math.max(1,Math.min(99,base-trend*(n-1-i)/(n-1)+v)))}o[n-1]=base;return o};
const D=[{k:"Memory",v:86,free:"3.4 GB free",h:walk(86,16,120,7,38)},{k:"CPU",v:34,free:"16 cores",h:walk(34,46,120,11)},{k:"GPU",v:12,free:"34 °C",h:walk(12,20,120,5)},{k:"Disk",v:95,free:"52 GB free",more:"6 GB more than last week"}];
const L=[{n:"Claude",p:"",src:"claude",r:[["This week",41,"resets Mon"]]},{n:"OpenAI",p:"",src:"gpt",r:[["This week",72,"resets Thu"]]}];
const tone=v=>v>=90?["var(--max)","Almost full"]:v>=75?["var(--hi)","High"]:["var(--ok)",""];
// The bar fills as the limit is used: calm, amber from 75%, red from 90%.
const left=v=>tone(100-v)[0];
const tip=el("div","sys-tip");const showTip=(a,b,x,y)=>{tip.textContent="";tip.append(a+" ",el("span","",b));tip.style.opacity=1;const w=tip.offsetWidth;tip.style.left=Math.max(8,Math.min(innerWidth-w-8,x-w/2))+"px";tip.style.top=y+6+"px"};
const R=36.5,LEN=Math.PI*R,arc=`M3.5 42A${R} ${R} 0 0 1 76.5 42`;
function gauge(d){const t=el("div","sys-t"),g=el("div","sys-g"),s=sv("svg",{viewBox:"0 0 80 46","aria-hidden":"true"});
 const z=[[0,75],[75,90],[90,100]];z.forEach(([a,b])=>s.append(sv("path",{d:arc,class:"tr","stroke-dasharray":`0 ${a/100*LEN+(a?1:0)} ${(b-a)/100*LEN-(a?1:0)-(b<100?1:0)} 999`})));
 const f=sv("path",{d:arc,class:"fl"});s.append(f);const num=el("b");g.append(s,num);
 const b=el("div","sys-d"),p=el("p"),w=el("em");p.append(el("b","",d.k),w);const q=el("p"),fr=el("small","",d.free);q.append(fr);
 const c=sv("svg",{class:"sys-s"}),bars=sv("g",{});if(d.h)c.append(bars);b.append(p,q);if(d.h)b.append(c);else b.append(el("small","sys-more",d.more));t.append(g,b);t.setAttribute("role","group");
 let shown=d.v,raf=0;const still=matchMedia("(prefers-reduced-motion:reduce)");
 /* one thin bar per sample, as many as fit; the newest carries the colour */
 const PW=5,H=24,fit=()=>Math.max(1,Math.floor(((c.clientWidth||130)+2)/PW));let n0=0;
 const line=()=>{if(!d.h)return;const n=fit(),w=c.clientWidth||130,h=d.h.slice(-n-1);n0=h.length;bars.replaceChildren(...h.map((v,i)=>{const y=Math.max(2,Math.round(v/100*H));return sv("rect",{x:w-3-(h.length-1-i)*PW,y:H-y,width:3,height:y,rx:1,class:i===h.length-1?"now":""})}))};
 if(d.h)new ResizeObserver(line).observe(c);
 const label=()=>{const [col,word]=tone(d.v);t.style.setProperty("--c",col);w.textContent=word;fr.textContent=d.free;t.setAttribute("aria-label",`${d.k} ${Math.round(d.v)} percent, ${d.free}`)};
 const put=v=>{f.setAttribute("stroke-dasharray",`${v/100*LEN} 999`);num.firstChild.nodeValue=String(Math.round(v))};num.append("",el("i","","%"));num.insertBefore(document.createTextNode(""),num.firstChild);
 const glide=()=>{cancelAnimationFrame(raf);if(still.matches||document.hidden){shown=d.v;put(shown);return}const from=shown,to=d.v,t0=performance.now(),run=n=>{const k=Math.min(1,(n-t0)/1400),e=1-Math.pow(1-k,3);shown=from+(to-from)*e;put(shown);if(k<1)raf=requestAnimationFrame(run)};raf=requestAnimationFrame(run)};
 d.draw=()=>{label();line(d.h);glide()};
 d.add=v=>{d.v=v;label();glide();if(!d.h)return;d.h=[...d.h.slice(-119),v];line();if(still.matches||document.hidden)return;
  bars.animate([{transform:`translateX(${PW}px)`},{transform:"none"}],{duration:280,easing:"cubic-bezier(.2,0,0,1)"});const last=bars.lastChild;last.animate([{transform:"scaleY(0)"},{transform:"none"}],{duration:280,easing:"cubic-bezier(.2,0,0,1)"})};
 c.addEventListener("pointermove",e=>{const r=c.getBoundingClientRect(),z=r.width/(c.clientWidth||1),ago=Math.max(0,Math.min(n0-1,Math.floor((r.right-e.clientX)/z/PW))),sec=ago*2;showTip(Math.round(d.h[d.h.length-1-ago])+"%",ago?(sec<60?sec+" s ago":Math.floor(sec/60)+" min "+(sec%60?sec%60+" s ":"")+"ago"):"now",e.clientX,r.bottom);[...bars.children].forEach((x,i)=>x.toggleAttribute("data-on",i===n0-1-ago))});
 c.addEventListener("pointerleave",()=>{tip.style.opacity=0;[...bars.children].forEach(x=>x.removeAttribute("data-on"))});label();line(d.h);put(d.v);return t}
const ico=p=>{const s=sv("svg",{viewBox:"0 0 24 24",fill:"none",stroke:"currentColor","stroke-width":1.75,"stroke-linecap":"round","stroke-linejoin":"round"});p.forEach(d=>s.append(sv("path",{d})));return s};
function build(team){const sys=el("div","sys");
 const h1=el("div","sys-h");h1.append(ico(["M12 14l4-4","M3.34 19a10 10 0 1 1 17.32 0"]),el("span","","Computer"));
 const go=el("button","sys-go","Optimize");go.type="button";h1.append(go);
 const b1=el("div","sys-b"),note=el("div","sys-note"),nb=el("b","","Room for 1 more agent"),ns=el("small","","Memory is nearly full");note.append(nb,ns);const grid=el("div","sys-grid");D.forEach(d=>grid.append(gauge(d)));b1.append(note,grid);
 const h2=el("div","sys-h");h2.append(ico(["M12 6v6l4 2","M21 12a9 9 0 1 1-18 0a9 9 0 0 1 18 0"]),el("span","","Limits"));
 const b2=el("div","sys-b"),l=el("div","sys-l");
 const logo={claude:[...team.querySelectorAll(".map-row")].find(n=>/Opus|Sonnet/.test(n.textContent)),gpt:[...team.querySelectorAll(".map-row")].find(n=>/GPT/.test(n.textContent))};
 L.forEach(a=>{const x=el("div"),p=el("div","sys-p"),src=logo[a.src]&&[...logo[a.src].querySelectorAll("svg,img")].find(n=>!n.closest(".map-mark,.map-slot"));if(src)p.append(src.cloneNode(true));p.append(el("b","",a.n),el("small","",a.p));x.append(p);
  a.r.forEach(([n,v,when,warn])=>{const r=el("div","sys-r"),q=el("p"),m=el("div","sys-m"),i=el("i"),s=el("span");s.append(el("b","",(100-v)+"% used")," · ",el(warn?"em":"span","",when));q.append(el("span","",n),s);i.style.width=(100-v)+"%";i.style.setProperty("--c",left(v));m.append(i);r.append(q,m);x.append(r)});l.append(x)});b2.append(l);
 const sa=el("div","sys-a"),sc=el("div","sys-c");sa.append(h1,b1);sc.append(h2,b2);sys.append(sa,sc);document.body.append(tip);team.append(sys);
 const fit=()=>team.style.setProperty("--sysh",sys.offsetHeight/(innerWidth>=2300?1.2:1)+"px");new ResizeObserver(fit).observe(sys);addEventListener("resize",fit);fit();
 const base={Memory:86,CPU:34,GPU:12},amp={Memory:1.2,CPU:16,GPU:7};setInterval(()=>{if(document.hidden)return;D.forEach(d=>{if(!(d.k in base))return;const n=Math.max(2,Math.min(99,d.v+(base[d.k]-d.v)*.45+(Math.random()-.5)*amp[d.k]));if(d.k==="Memory")d.free=((100-n)/100*23.8).toFixed(1)+" GB free";d.add(n)})},2000);
 go.onclick=()=>{go.disabled=true;go.textContent="";const s=sv("svg",{viewBox:"0 0 16 16",fill:"currentColor"});[[1,9,0],[9,9,.25],[1,1,.5],[9,1,.75]].forEach(([x,y,t])=>{const r=sv("rect",{x,y,width:6,height:6,rx:1});r.style.animationDelay=t+"s";s.append(r)});go.append(s,"Optimizing");
  const tell=d=>dispatchEvent(new CustomEvent("speed",{detail:d}));
  const st=[["Looking at what is running",""],["Closing 3 finished servers",""],["Clearing old test data",""]];let i=0;const step=()=>{if(i<st.length){const x=st[i++];nb.textContent=x[0];ns.textContent="Speed is working";tell({start:i===1,text:x[0]});if(i===3){base.Memory=61;D[0].add(61)}setTimeout(step,2600)}else{nb.textContent="Room for 4 more agents";ns.textContent="Freed 5.9 GB";tell({done:true,text:"Freed 5.9 GB",say:"Speed freed 5.9 GB. There is room for 4 more agents now."});go.disabled=false;go.textContent="Optimize"}};step()}}
const wait=()=>{const t=document.querySelector(".am-team"),n=t&&t.querySelectorAll(".map-row").length;n>0&&t.querySelector(".am-list")?build(t):setTimeout(wait,120)};wait()})();
/* stretch the panes: positions kept on this computer, double click puts a line back */
(()=>{const K="director-panes",D={chat:40,list:33.333,strip:0};let v={...D};try{v={...D,...JSON.parse(localStorage.getItem(K)||"{}")}}catch{}
const go=()=>{const main=document.querySelector("main"),team=document.querySelector(".am-team"),sys=team&&team.querySelector(".sys"),list=team&&team.querySelector(".am-list");if(!main||!sys||!list)return setTimeout(go,150);
 const mk=(c,l)=>{const d=document.createElement("div");d.className="drag "+c;d.tabIndex=0;d.setAttribute("role","separator");d.setAttribute("aria-label",l);d.setAttribute("aria-orientation",c==="x"?"vertical":"horizontal");document.body.append(d);return d};
 const a=mk("x","Chat and agent map"),b=mk("x","Agent map and checklist"),c=mk("y","Computer and limits");
 const lim=(n,lo,hi)=>Math.max(lo,Math.min(hi,n));
 const put=()=>{main.dataset.cut="";team.dataset.cut="";main.style.setProperty("--chat",v.chat);team.style.setProperty("--list",v.list);if(v.strip){team.dataset.tall="";team.style.setProperty("--strip",v.strip+"px")}else{delete team.dataset.tall}};
 const place=()=>{const t=team.getBoundingClientRect();if(t.width)team.style.setProperty("--list",lim(v.list,30600/t.width,100-37600/t.width));const l=list.getBoundingClientRect(),s=sys.getBoundingClientRect();a.style.cssText=`left:${t.left}px;top:${t.top}px;height:${t.height}px`;b.style.cssText=`left:${l.left}px;top:${t.top}px;height:${t.height}px`;c.style.cssText=`left:${t.left}px;top:${s.top}px;width:${t.width}px`};
 const save=()=>{try{localStorage.setItem(K,JSON.stringify(v))}catch{}};
 const set=(k,n)=>{v[k]=n;put();place()};
 const at={chat:e=>{const m=main.getBoundingClientRect();return lim((e.clientX-m.left)/m.width*100,22,62)},list:e=>{const t=team.getBoundingClientRect();return lim((t.right-e.clientX)/t.width*100,18,60)},strip:e=>{const t=team.getBoundingClientRect();return Math.round(lim(t.bottom-e.clientY,48,t.height*.8))}};
 [[a,"chat",1],[b,"list",-1],[c,"strip",-1]].forEach(([h,k,dir])=>{
  h.addEventListener("pointerdown",e=>{if(e.button)return;e.preventDefault();h.setPointerCapture(e.pointerId);h.dataset.on="";document.body.dataset.drag=k==="strip"?"y":"x";
   const mv=e=>set(k,at[k](e)),up=()=>{h.removeEventListener("pointermove",mv);delete h.dataset.on;delete document.body.dataset.drag;save()};h.addEventListener("pointermove",mv);h.addEventListener("pointerup",up,{once:true});h.addEventListener("pointercancel",up,{once:true})});
  h.addEventListener("dblclick",()=>{set(k,D[k]);save()});
  h.addEventListener("keydown",e=>{const step=k==="strip"?16:1.5,way={ArrowLeft:-1,ArrowRight:1,ArrowUp:-1,ArrowDown:1}[e.key];if(!way)return;if((k==="strip")!==(e.key==="ArrowUp"||e.key==="ArrowDown"))return;e.preventDefault();
   const now=k==="strip"?(v.strip||sys.getBoundingClientRect().height):v[k],t=team.getBoundingClientRect();set(k,k==="strip"?Math.round(lim(now-way*step,48,t.height*.8)):lim(now+way*dir*step,k==="chat"?22:18,k==="chat"?62:60));save()})});
 put();place();new ResizeObserver(place).observe(sys);new ResizeObserver(place).observe(list);addEventListener("resize",place)};go()})();
