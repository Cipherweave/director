import { useSyncExternalStore } from 'react'
import { Button } from '@/components/ui/button'
import { Network } from 'lucide-react'

const listeners = new Set<() => void>()
let visible = localStorage.getItem('agentMap.open') === '1'
function subscribe(listener: () => void) {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}
export function useAgentMap() {
  return useSyncExternalStore(subscribe, () => visible)
}
export function toggleAgentMap() {
  visible = !visible
  localStorage.setItem('agentMap.open', visible ? '1' : '0')
  for (const listener of listeners) {
    listener()
  }
}
export function AgentsSwitch() {
  const open = useAgentMap()
  return (
    <Button
      variant="ghost-inset"
      className="my-auto h-6 shrink-0 gap-1 px-2 text-xs"
      aria-pressed={open}
      onClick={toggleAgentMap}
    >
      <Network />
      Agents
    </Button>
  )
}
