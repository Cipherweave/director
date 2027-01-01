// On a board in long use nearly every agent is a helper inside a chat, or a command, that ended and
// was put away. Comparing each of them at every update held up the app; they hardly ever change.
import type { Chat } from './shared'

/** Over and put away: it is looked at again only now and then. */
export const isSettled = (v: unknown) => {
  const n = v as Partial<Chat> | null | undefined
  return !!n && typeof n === 'object' && n.archived === true && !!n.helper
}
/** How long a change in one of them may wait; on disk the pause between two saves comes on top. */
export const SETTLED_WAIT = 5000

/**
 * Says which entries this comparison may pass over: none when the last whole one is long ago. After
 * one that passed some over `again` is called in time, so the last comparison is always a whole one.
 */
export function passOver(again: () => void, wait = SETTLED_WAIT) {
  let whole = -Infinity
  let timer: ReturnType<typeof setTimeout> | undefined
  return {
    next(all = false) {
      const now = performance.now()
      if (all || now - whole >= wait) {
        whole = now
        clearTimeout(timer)
        timer = undefined
        return
      }
      if (!timer) {
        timer = setTimeout(
          () => {
            timer = undefined
            // The one that is asked for now is a whole one, whatever comes first.
            whole = -Infinity
            again()
          },
          wait - (now - whole)
        )
        timer.unref?.()
      }
      return { skip: (now: unknown, before: unknown) => isSettled(now) && isSettled(before) }
    }
  }
}
