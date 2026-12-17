import { useSyncExternalStore } from 'react'
const defaults = { chat: 0.4, map: 2 / 3, stack: 2 / 3 }
type Split = keyof typeof defaults
const listeners = new Set<() => void>()
function subscribe(listener: () => void) {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}
function set(split: Split, ratio: number) {
  localStorage.setItem(`agentMap.${split}`, String(ratio))
  for (const listener of listeners) {
    listener()
  }
}
export function resetSplits() {
  for (const key of Object.keys(defaults) as Split[]) {
    set(key, defaults[key])
  }
}
export function useSplit(split: Split) {
  const ratio = useSyncExternalStore(
    subscribe,
    () => Number(localStorage.getItem(`agentMap.${split}`)) || defaults[split]
  )
  return {
    ratio,
    onDoubleClick: resetSplits,
    onResizeStart: () => {},
    onRatioChange: (v: number) => set(split, v)
  }
}
function watch(listener: () => void) {
  window.addEventListener('resize', listener)
  return () => window.removeEventListener('resize', listener)
}
export function useStacked() {
  return useSyncExternalStore(watch, () => window.innerWidth < 1100)
}
