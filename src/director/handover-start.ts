import { queuedReason } from './capacity'
import { rooms } from './room-state'
import { cancelStart, scheduleCheckedStart } from './start-queue'
import type { provider } from './provider'
import type { Chat, View } from './shared'

export function candidateStart(
  view: View,
  candidate: Chat,
  start: () => ReturnType<typeof provider>,
  fail: (reason: string) => void,
  update: () => void
) {
  scheduleCheckedStart(candidate, {
    check: () => queuedReason(false, view, candidate),
    start,
    silent: () => fail('The replacement program did not open.'),
    failed: (e) => fail(e instanceof Error ? e.message : 'Could not start the replacement.'),
    update
  })
  return {
    cancel: () => cancelStart(candidate),
    commit(id: string, client: ReturnType<typeof provider>) {
      rooms.transfer(candidate.id, id)
      candidate.id = id
      client.identify(id)
    }
  }
}

export function replacement(n: Chat, next: string, options?: View['preference']): Chat {
  return {
    ...n,
    ...options,
    id: next,
    slot: undefined,
    session: next,
    conversation: undefined,
    transcript: undefined,
    history: undefined,
    transcriptCursor: undefined,
    eventIds: undefined,
    context: undefined,
    health: undefined,
    connectors: undefined,
    reported: undefined,
    queued: undefined,
    sent: undefined,
    messages: [],
    ready: false,
    tasks: 0
  }
}
