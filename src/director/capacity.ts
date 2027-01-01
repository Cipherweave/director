import { diskCapacity } from '../shared/agent-map/resources'
import type { KeeperSide } from '../shared/agent-map/keeper'
import { startDisk } from './start-disk'

export const sideOf = (wsl?: boolean, windows?: boolean): KeeperSide =>
  wsl ? 'ubuntu' : windows ? 'windows' : 'unix'

export async function diskReason(folder: string) {
  return folder ? diskCapacity({ disk: await startDisk(folder) }) : ''
}

export async function checkDisk(folder: string) {
  const reason = await diskReason(folder)
  if (reason) throw new Error(reason)
}
