import { candidateStart, replacement } from './handover-start'
import { randomUUID } from 'node:crypto'
import { roleFor } from '../shared/agent-map/roles'
import { roleText } from './runtime'
import { provider, type Event } from './provider'
import type { Chat, View } from './shared'
import { hooksOf } from './hooks'
import { unsafe, workingHelpers } from './reload-wait'
import { clearAttempts } from './health'
import { properties } from './stream'
import { callerMark } from './heavy-owner'
import { record } from './handover-record'
import { noteTaker, WORKING_AGAIN } from './handover-during'
import { answer, duties, sameWords, handoverFailed as failed, type Notes } from './readback'

type Client = ReturnType<typeof provider>
export type Host = {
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

/** A reload that new work keeps cancelling stops here and says so. */
const TRIES = 3
const ROOM_WAIT = 600000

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
    const again = reason === WORKING_AGAIN && !options && n.conversation === original
    if (again) {
      n.reloadTries = (n.reloadTries ?? 0) + 1
    }
    if (again && n.reloadTries! < TRIES) {
      n.reloadWhenFree = true
    } else if (again) {
      n.reloadTries = undefined
      n.reloadError =
        'Reload cancelled. New work kept starting while it ran. Press Reload when this chat is quiet.'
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
  const role = roleText(roleFor(view.roles, n), folder)
  async function transfer(notes: Notes) {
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
      const prompt = n.interactive ? check.prompt : [role, check.prompt].filter(Boolean).join('\n')
      let verified = false
      let arrived = false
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
        // Its screen may still show the finished turn for a moment: only new words mean new work.
        if (failed(e) || (verified && (e.user || e.woken))) {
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
        if (e.received != null) {
          // The program's own word for what it was given: every part of the notes is in it.
          if (!sameWords(e.received, prompt)) {
            return cancel('Part of the notes did not reach the new chat.')
          }
          arrived = true
        }
        const reply = read(e)
        if (reply !== undefined) {
          if (
            verified ||
            !reply ||
            !check.matches(reply) ||
            !candidate.conversation ||
            // A terminal can lose typed text; the app interface takes a message whole or not at all.
            (n.interactive && !arrived)
          ) {
            return cancel('The new chat did not confirm its notes.')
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
          callers: callerMark(fresh.token),
          step: undefined,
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
        n.reloadTries = undefined
        launch!.commit(n.id, fresh)
        committed = true
        finish()
        clients.set(n.id, fresh)
        current!.stop()
        host.release(n)
        host.deliver(n)
      }
      let waiting = false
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
            prompt,
            event,
            undefined,
            role,
            [],
            hooksOf(view, n, update),
            view.settings?.codexAutoReview
          )
          return fresh
        },
        cancel,
        () => {
          if (candidate.coming === 'queued') {
            n.reloading = candidate.line
            // Waiting for room is not silence: the new chat has not been asked anything yet.
            if (!waiting) {
              waiting = true
              clearTimeout(timer)
              timer = setTimeout(() => {
                const why = candidate.line.replace(/^Queued\. /, '')
                cancel(`The new chat could not start. ${why}`)
              }, ROOM_WAIT)
            }
          }
          update()
        }
      )
    } catch {
      cancel('Could not save the handover or start the program.')
    }
  }
  const slow = () => cancel('The old chat did not finish the handover.')
  swaps.set(n.id, cancel)
  n.reloadError = undefined
  n.reloadWhenFree = undefined
  n.reloading = 'Collecting open work'
  const take = noteTaker(
    n,
    current,
    cancel,
    () => {
      clearTimeout(timer)
      timer = setTimeout(slow, 150000)
    },
    (notes) => void transfer(notes)
  )
  preparing.set(n.id, (e) => {
    if (active()) {
      take(e)
    }
  })
  timer = setTimeout(slow, 150000)
  try {
    update()
    current.ask(duties)
  } catch {
    cancel('Could not request the handover.')
  }
}
