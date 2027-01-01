import { waitingText, type KeeperList } from '../../shared/agent-map/keeper'
import { keeperList } from './keeper-reader'

const ODD = /[\p{C}\p{Zl}\p{Zp}"]/gu

export function ownedSteps(list: KeeperList | undefined = keeperList()) {
  return (list?.rows ?? []).flatMap((row) => {
    if (row.kind !== 'build' || !row.alive || row.unsure || !row.owner || !row.name) return []
    const { owner, since, state, short, note, checked } = row
    if (state !== 'running' && state !== 'starting' && state !== 'waiting' && state !== 'stopping')
      return []
    const name = row.name.replace(ODD, '').slice(0, 60)
    if (!name) return []
    const waiting = state === 'waiting'
    const wait = waitingText({ state, short, note, since, checked })
    return [{ owner, name, waiting, since, wait }]
  })
}
