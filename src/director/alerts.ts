import { keeperList } from '../main/memory/keeper-reader'
import { sideOf } from './capacity'
import { windows } from './runtime'
import { measure } from './usage'
import { alarms } from '../shared/agent-map/resources'
import type { View } from './shared'
export async function sample(view: View, update: () => void) {
  const data = await measure(view.folder)
  const director = view.board.nodes[0]
  if (director) {
    const now = Date.now()
    const active = alarms(data)
    const notices: string[] = []
    for (const [id, msg] of active) {
      if (!msg || now - (director.alerts?.[id] ?? 0) < 3600000) {
        continue
      }
      ;(director.alerts ??= {})[id] = now
      notices.push(msg)
    }
    if (notices.length) {
      director.computer = {
        ...director.computer,
        ...Object.fromEntries([...active].filter(([, msg]) => notices.includes(msg)))
      }
      update()
    }
  }
  return {
    ...data,
    room: keeperList()?.room?.[sideOf(view.wsl || (!windows && !!data.wsl), windows)]
  }
}
