import type { MapCheck } from '../shared/agent-map/types'
import { waiter } from './item-state'
import type { Board } from './shared'

/** A wait that is only for the install is what ready means; it never keeps an item off the square. */
export const onlyInstall = (why?: string) =>
  !!why && /\binstall/i.test(why) && !/\b(?:answer|decide|approve|pay|password|admin)\b/i.test(why)

/** Finished, waiting for the check: with proof, and with nothing still open. The build is extra. */
export function readyBuild(board: Board, item: MapCheck, build: string, proof: string) {
  if (build && !/^[\w][\w.+-]{0,127}$/.test(build)) {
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
    throw new Error('Say how it was checked with --proof.')
  }
  return build || undefined
}
