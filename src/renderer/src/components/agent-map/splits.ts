import {useSyncExternalStore} from 'react'
const defaults={chat:.4,map:2/3,stack:2/3}
type Split=keyof typeof defaults
const listeners=new Set<()=>void>()
function subscribe(listener:()=>void){
 listeners.add(listener)
 return ()=>{listeners.delete(listener)}
}
function set(split:Split,ratio:number){
 localStorage.setItem('agentMap.'+split,String(ratio))
 for(const listener of listeners)listener()
}
export function resetSplits(){
 for(const key of Object.keys(defaults) as Split[])set(key,defaults[key])
}
export function useSplit(split:Split){
 const ratio=useSyncExternalStore(subscribe,()=>Number(localStorage.getItem('agentMap.'+split))||defaults[split])
 return {ratio,onDoubleClick:resetSplits,onResizeStart:()=>{},onRatioChange:(v:number)=>set(split,v)}
}
const narrow=window.matchMedia('(width < 1100px)')
function watch(listener:()=>void){
 narrow.addEventListener('change',listener)
 return ()=>narrow.removeEventListener('change',listener)
}
export function useStacked(){
 return useSyncExternalStore(watch,()=>narrow.matches)
}
