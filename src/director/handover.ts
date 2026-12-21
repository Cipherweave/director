import { candidateStart, replacement } from './handover-start'
import { randomUUID } from 'node:crypto'
import { roleText } from './runtime'
import { provider, type Event } from './provider'
import type { Chat, View } from './shared'
import { hooksOf } from './hooks'
import { unsafe, workingHelpers } from './reload-wait'
import { clearAttempts } from './health'
import { nativeEvents } from './native'
import { reflect, properties } from './stream'
import { record } from './handover-record'
import { answer, duties, notesOf, handoverFailed as failed } from './readback'

type Client = ReturnType<typeof provider>
type Host = {
  swaps: Map<string, (reason?: string) => void>
  preparing: Map<string, (e: Event) => void>
  verify: () => void
  clients: Map<string, Client>
  view: View
  update: () => void
  receive: (node: Chat, e: Event) => void
  release: (node: Chat) => void
  deliver: (node: Chat) => void
  root: string
}

export const WORKING_AGAIN = 'working'

export function reload(n: Chat, host: Host, options?: View['preference'], stop = false) {
  const { swaps, preparing, clients, view, update } = host
  const current = clients.get(n.id)
  const exempt = new Set(stop ? workingHelpers(view.board.nodes, n) : [])
  const busy = () => unsafe(n) || workingHelpers(view.board.nodes, n).some((x) => !exempt.has(x))
  if (!current || busy() || swaps.has(n.id)) {
    throw new Error('Wait for a quiet prompt before reloading.')
  }
  host.verify()
  const next = randomUUID()
  const original = n.conversation
  let fresh: Client | undefined
  let launch: ReturnType<typeof candidateStart> | undefined
  let committed = false
  let timer: ReturnType<typeof setTimeout>
  const active = () => swaps.get(n.id) === cancel
  function finish() {
    clearTimeout(timer)
    swaps.delete(n.id)
    preparing.delete(n.id)
    n.reloading = undefined
  }
  function cancel(reason = 'The session changed.') {
    if (!active()) {
      return
    }
    finish()
    launch?.cancel()
    fresh?.stop()
    if (reason === WORKING_AGAIN && !options && n.conversation === original) {
      n.reloadWhenFree = true
    } else {
      n.reloadError = `Reload cancelled. ${reason}`
    }
    update()
    if (
      reason !== 'The session changed.' &&
      reason !== 'Closing the session.' &&
      reason !== WORKING_AGAIN &&
      !unsafe(n) &&
      clients.get(n.id) === current
    ) {
      host.deliver(n)
    }
  }
  const folder = n.folder || view.folder
  const role = roleText(
    n.depth === 0 ? view.roles.director : view.roles.manager,
    folder,
    options?.agent ?? n.agent
  )
  async function transfer(notes: NonNullable<ReturnType<typeof notesOf>>) {
    preparing.delete(n.id)
    n.reloading = 'Checking the handover'
    try {
      update()
      const check = await record(view, n, host.root, next, notes, options?.model)
      if (!active()) {
        return
      }
      if (busy() || original !== n.conversation) {
        return cancel('The chat changed.')
      }
      clearTimeout(timer)
      timer = setTimeout(() => cancel('The new chat did not answer.'), 180000)
      const candidate = replacement(n, next, options)
      // Terminal callbacks keep their node reference for the life of the process.
      const target = new Proxy(candidate, {
        get: (obj, key) => Reflect.get(committed ? n : obj, key),
        set: (obj, key, value) => Reflect.set(committed ? n : obj, key, value)
      })
      const read = answer()
      let verified = false
      function event(e: Event) {
        if (committed) {
          if (clients.get(n.id) === fresh) {
            host.receive(n, e)
          }
          return
        }
        if (!active()) {
          return
        }
        if (failed(e) || (verified && (e.user || e.woken || e.screenState === 'busy'))) {
          return cancel('The new chat could not complete verification.')
        }
        if (e.conversation) {
          if (
            view.board.nodes.some((x) => x.conversation === e.conversation) ||
            (candidate.conversation && candidate.conversation !== e.conversation)
          ) {
            return cancel('The session ID was reused or changed.')
          }
          candidate.conversation = e.conversation
        }
        properties(candidate, e)
        if (e.connectors) {
          candidate.connectors = e.connectors
        }
        const reply = read(e)
        if (reply !== undefined) {
          if (verified || !reply || !check.matches(reply) || !candidate.conversation) {
            return cancel('The new chat did not repeat the handover correctly.')
          }
          verified = true
        }
        if (!verified || (n.interactive && e.screenState !== 'ready')) {
          return
        }
        if (
          !fresh ||
          clients.get(n.id) !== current ||
          n.conversation !== original ||
          busy() ||
          !check.unchanged()
        ) {
          return cancel('The chat or its assignments changed.')
        }
        const before = { ...n }
        const preference = view.preference
        Object.assign(n, options, {
          session: next,
          screen: fresh.screen,
          conversation: candidate.conversation,
          transcript: candidate.transcript,
          transcriptCursor: candidate.transcriptCursor,
          history: undefined,
          eventIds: candidate.eventIds,
          reported: candidate.reported,
          connectors: candidate.connectors,
          context: candidate.context,
          health: candidate.health,
          mapUnavailable: candidate.mapUnavailable,
          tasks: candidate.tasks,
          swapped: Date.now(),
          reloading: undefined,
          restored: false,
          ready: !!n.interactive,
          line: 'Ready'
        })
        if (options) {
          view.preference = options
        }
        try {
          update()
        } catch {
          for (const key of Object.keys(n)) {
            if (!Object.hasOwn(before, key)) {
              Reflect.deleteProperty(n, key)
            }
          }
          Object.assign(n, before)
          view.preference = preference
          return cancel('Could not save the new chat.')
        }
        clearAttempts(n)
        launch!.commit(n.id, fresh)
        committed = true
        finish()
        clients.set(n.id, fresh)
        current!.stop()
        host.release(n)
        host.deliver(n)
      }
      launch = candidateStart(
        view,
        candidate,
        () => {
          if (!active() || busy() || original !== n.conversation) {
            throw new Error('The chat changed while waiting for room.')
          }
          candidate.coming = undefined
          n.reloading = 'Checking the handover'
          clearTimeout(timer)
          timer = setTimeout(() => cancel('The new chat did not answer.'), 180000)
          fresh = provider(
            folder,
            target,
            n.interactive ? check.prompt : [role, check.prompt].filter(Boolean).join('\n'),
            event,
            undefined,
            role,
            [],
            hooksOf(view, n, update),
            view.settings?.codexAutoReview !== false
          )
          return fresh
        },
        cancel,
        () => {
          if (candidate.coming === 'queued') {
            n.reloading = candidate.line
          }
          update()
        }
      )
    } catch {
      cancel('Could not save the handover or start the program.')
    }
  }
  const collect = answer()
  let notes: ReturnType<typeof notesOf>
  swaps.set(n.id, cancel)
  n.reloadError = undefined
  n.reloadWhenFree = undefined
  n.reloading = 'Collecting open work'
  preparing.set(n.id, (e) => {
    if (!active()) {
      return
    }
    if (e.screenState) {
      n.ready = e.screenState === 'ready'
    }
    if (failed(e) || e.woken || (e.user && e.user !== duties)) {
      return cancel('The old chat could not finish the handover.')
    }
    const reply = collect(e)
    if (reply !== undefined) {
      notes = reply ? notesOf(reply) : undefined
      if (!notes) {
        return cancel('The old chat did not confirm its work was saved.')
      }
    }
    if (notes && (!n.interactive || e.screenState === 'ready')) {
      void transfer(notes)
    }
  })
  timer = setTimeout(() => cancel('The old chat did not finish the handover.'), 150000)
  try {
    update()
    current.ask(duties)
  } catch {
    cancel('Could not request the handover.')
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
    (e.user != null && (!draft || e.user !== duties))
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
