// What the old chat says and does while it is being reloaded.
import { nativeEvents } from './native'
import { reflect, properties } from './stream'
import {
  answer,
  askedNotes,
  moreNotes,
  notesOf,
  handoverFailed as failed,
  type Notes
} from './readback'
import type { Event } from './provider'
import type { Chat, View } from './shared'
import type { Host } from './handover'

export const WORKING_AGAIN = 'working'

/** Reads the old chat's notes, and asks once more when they are not complete. */
export function noteTaker(
  n: Chat,
  old: { ask: (text: string) => void },
  cancel: (reason: string, step: 'notes') => void,
  restartClock: () => void,
  done: (notes: Notes) => void
) {
  let collect = answer()
  let notes: Notes | undefined
  let asked = 1
  let owing = false
  return (e: Event) => {
    if (e.screenState) {
      n.ready = e.screenState === 'ready'
    }
    if (failed(e) || e.woken || (e.user && !askedNotes(e.user))) {
      return cancel('The old chat could not finish the handover.', 'notes')
    }
    const reply = collect(e)
    if (reply !== undefined) {
      notes = reply ? notesOf(reply) : undefined
      if (!notes) {
        if (asked > 1) {
          return cancel('The notes of the old chat were not complete.', 'notes')
        }
        asked++
        owing = true
        collect = answer()
      }
    }
    // Asked only once its screen takes words again.
    if (owing && (!n.interactive || e.screenState === 'ready')) {
      owing = false
      restartClock()
      try {
        old.ask(moreNotes)
      } catch {
        return cancel('Could not request the handover.', 'notes')
      }
    }
    if (notes && (!n.interactive || e.screenState === 'ready')) {
      done(notes)
    }
  }
}

// Only the old session's own handover turn is private. New work cancels the swap.
export function duringReload(
  n: Chat,
  e: Event,
  swaps: Host['swaps'],
  preparing: Host['preparing'],
  view: View,
  update: Host['update']
) {
  const cancel = swaps.get(n.id)
  if (!cancel) {
    return false
  }
  const draft = preparing.get(n.id)
  if (
    e.failure ||
    e.cleared ||
    e.question ||
    e.woken ||
    (e.user != null && (!draft || !askedNotes(e.user)))
  ) {
    cancel(e.failure || e.cleared ? 'The session changed.' : WORKING_AGAIN)
    return false
  }
  if (!draft) {
    if (e.note || e.say || e.delta || e.screenState === 'busy') {
      cancel(WORKING_AGAIN)
    }
    return false
  }
  if (e.screenState === 'waiting' || e.screenState === 'unsent') {
    reflect(view, n, e)
  }
  properties(n, e)
  if (e.native) {
    nativeEvents(n, view, e.native, update)
  }
  draft(e)
  update()
  return true
}
