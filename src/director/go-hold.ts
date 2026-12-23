// Several restarts planned one after another: the go is held back before closing. After the first reopening
// nobody is told to go on; the words go once, when the time is up or with the next reopening,
// whichever comes first. A hold always ends: a missing, broken or old one counts as none.
import { enqueue } from './queue'
import { CONTINUE, forPerson, opened, resting, told } from './resume'
import type { View } from './shared'

const MOST = 15 * 60000
/** Between two agents told to go on: never all at the same instant. */
const APART = 3000
const timers = new WeakMap<View, ReturnType<typeof setTimeout>>()

export function setHold(view: View, minutes: number) {
  if (!(minutes >= 1 && minutes <= MOST / 60000)) {
    throw new Error('Give --minutes from 1 to 15.')
  }
  view.goHold = { until: Date.now() + minutes * 60000 }
  return view.goHold
}

const good = (hold: View['goHold']) => {
  const left = Number(hold?.until) - Date.now()
  return !!hold && !hold.seen && left > 0 && left <= MOST
}

/** As the app starts: a hold given in one project tab counts for all of them. */
export function beginHolds(views: View[], update: () => void) {
  const hold = views
    .map((v) => v.goHold)
    .filter(good)
    .sort((a, b) => b!.until - a!.until)[0]
  for (const view of views) {
    view.goHold = hold && { ...hold }
    beginHold(view, update)
  }
}

/** As the app starts, before anybody is opened. */
export function beginHold(view: View, update: () => void) {
  clearTimeout(timers.get(view))
  const hold = view.goHold
  if (!hold || !good(hold)) {
    view.goHold = undefined
    view.board.nodes.forEach((n) => resting.delete(n))
    return
  }
  hold.seen = true
  view.board.nodes.forEach((n) => resting.add(n))
  const release = () => {
    view.goHold = undefined
    view.board.nodes.forEach((n) => resting.delete(n))
    // Those not opened yet keep their mark and are told as they open.
    const due = view.board.nodes.filter(
      (n) => n.parent && n.cut && n.interactive && (n.coming !== 'waits' || opened.has(n))
    )
    due.forEach((n, i) =>
      setTimeout(() => {
        // Looked at again now: much may have happened while it rested.
        const paused = n.held || n.state === 'Paused'
        if (!n.cut || paused || !view.board.nodes.includes(n)) {
          // A paused one keeps its mark: its Continue tells it.
          return
        }
        const over =
          n.archived ||
          n.removed ||
          n.retired ||
          n.state === 'Stopped' ||
          n.state === 'Failed' ||
          n.state === 'Waiting for you' ||
          !!n.question ||
          n.task?.state === 'handed in' ||
          !!n.task?.waits ||
          forPerson(view.board, n)
        if (!over && !told(n)) {
          enqueue(n, CONTINUE, 'Director app')
        }
        n.cut = undefined
        update()
      }, i * APART).unref?.()
    )
    update()
  }
  const timer = setTimeout(release, hold.until - Date.now())
  timer.unref?.()
  timers.set(view, timer)
}
