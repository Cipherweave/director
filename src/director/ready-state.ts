import type { MapCheck } from '../shared/agent-map/types'
import { confirmationOwner, waiter } from './item-state'
import type { Board, Chat } from './shared'

/** A wait that is only for the install is what ready means; it never keeps an item off the square. */
export const onlyInstall = (why?: string) =>
  !!why && /\binstall/i.test(why) && !/\b(?:answer|decide|approve|pay|password|admin)\b/i.test(why)

export function readyBuild(board: Board, item: MapCheck, build: string, proof: string) {
  if (!build || !/^[\w][\w.+-]{0,127}$/.test(build)) {
    throw new Error('Name the build with --in "commit or version".')
  }
  const waiting = waiter(board, item)
  const reason =
    (onlyInstall(item.waits) ? '' : item.waits) ||
    item.after ||
    item.question ||
    (waiting && (waiting.line || 'The person must answer.'))
  if (reason) {
    throw new Error(`Still waiting: ${reason}. Finish that before marking it ready.`)
  }
  if (!proof && !item.checked) {
    throw new Error('Say which test passed with --proof. Ready waits only for installation.')
  }
  return build
}

export function confirmBuild(board: Board, n: Chat, item: MapCheck) {
  if (!item.builtIn) {
    return
  }
  if (!item.installedIn) {
    throw new Error(`Build ${item.builtIn} is not installed yet.`)
  }
  const owner = confirmationOwner(board, item)
  if (owner !== n) {
    throw new Error(`Only the owner, ${owner.name}, can confirm it with --done and --proof.`)
  }
}
