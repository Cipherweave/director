import { waitingText } from '../shared/agent-map/keeper'
import { critical } from './signals'
import { candidateStart, replacement } from './handover-start'
import { fact } from './fact-line'
import { startsAs } from './program-options'
import { randomUUID } from 'node:crypto'
import { join } from 'node:path'
import { roleFor } from '../shared/agent-map/roles'
import { providerPath, roleText } from './runtime'
import { provider, type Event } from './provider'
import type { Chat, View } from './shared'
import { holding, interrupted, notReloaded, unsafe } from './reload-wait'
import type { ReloadStep } from './critical-log'
import { clearAttempts } from './health'
import { newChat } from './worktime'
import { properties } from './stream'
import { callerMark } from './heavy-owner'
import { record } from './handover-record'
import { bindEarlier, CLOSED, dropEarlier, notAttached } from './earlier-chat'
import { noteTaker, WORKING_AGAIN } from './handover-during'
import { answer, duties, sameWords, handoverFailed as failed, type Notes } from './readback'

/** So long the new chat may take to read its notes: a Codex first opens its tools (codex-submit.ts). */
const ANSWER_MS = 300000
type Client = ReturnType<typeof provider>
/** What the computer itself calls it, such as ENOSPC: nothing of a path. */
const codeOf = (error: unknown) => {
  const code = (error as { code?: unknown } | undefined)?.code
  return typeof code === 'string' && /^[A-Z_]{3,20}$/.test(code) ? ` (${code}).` : '.'
}
const COULD_NOT_SAVE = 'Could not save the notes or start the program'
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

export function reload(n: Chat, host: Host, options?: View['preference'], stop = false) {
  const { swaps, preparing, clients, view, update } = host
  const current = clients.get(n.id)
  const exempt = new Set(stop ? holding(view.board.nodes, n).helpers : [])
  const busy = () => {
    const { helpers, step } = holding(view.board.nodes, n)
    return unsafe(n) || helpers.some((x) => !exempt.has(x)) || (!stop && !!step)
  }
  if (!current || busy() || swaps.has(n.id)) {
    throw new Error('Wait for a quiet prompt before reloading.')
  }
  host.verify()
  // By command only what was named changes, and the person's own choice for new chats stays.
  const chosen =
    options ??
    (n.choice && { agent: n.agent, model: n.model, exact: n.exact, effort: n.effort, ...n.choice })
  const next = randomUUID()
  const original = n.conversation
  const began = Date.now()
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
  function cancel(
    reason = 'The session changed.',
    step: ReloadStep = 'chat changed',
    error?: unknown
  ) {
    if (!active()) {
      return
    }
    finish()
    launch?.cancel()
    fresh?.stop()
    void dropEarlier(host.root, next)
    // Pressed with another model it is not asked again: that choice belongs to its own dialog.
    if (reason === WORKING_AGAIN && !options) {
      interrupted(n, began)
      return update()
    }
    if (!['The session changed.', 'Closing the session.', WORKING_AGAIN].includes(reason)) {
      critical('reload failed', 'handover', error, false, undefined, step)
    }
    n.reloadAgain = undefined
    notReloaded(
      n,
      reason === WORKING_AGAIN
        ? 'New work started while it ran. Press Reload when this chat is quiet.'
        : reason
    )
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
      const check = await record(view, n, host.root, next, notes, role, chosen?.model)
      if (!active()) {
        // Cancelled while they were written.
        return void dropEarlier(host.root, next)
      }
      if (busy() || original !== n.conversation) {
        return cancel(original === n.conversation ? WORKING_AGAIN : 'The chat changed.')
      }
      clearTimeout(timer)
      timer = setTimeout(() => cancel('The new chat did not answer.', 'no answer'), ANSWER_MS)
      const candidate = replacement(n, next, chosen)
      // Terminal callbacks keep their node reference for the life of the process.
      const target = new Proxy(candidate, {
        get: (obj, key) => Reflect.get(committed ? n : obj, key),
        set: (obj, key, value) => Reflect.set(committed ? n : obj, key, value)
      })
      const read = answer()
      const { prompt } = check
      let verified = false
      let arrived = false
      let renaming: 'asked' | 'done' | undefined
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
        if (e.keeper) {
          candidate.keeper = e.keeper
          clearTimeout(timer)
          n.reloading = waitingText(e.keeper) || 'Checking the handover'
          if (e.keeper.state !== 'waiting') {
            timer = setTimeout(() => cancel('The new chat did not answer.'), ANSWER_MS)
          }
          update()
          return
        }
        // Its screen may still show the finished turn for a moment: only new words mean new work.
        if (failed(e) || (verified && (e.user || e.woken))) {
          // What the program itself asks before it starts, such as whether it may trust this folder.
          const asks = e.asks?.split('. ')[0]
          return cancel(
            asks
              ? `${asks}. Answer it in a new chat in this folder, or press Reload again later.`
              : 'The new chat could not complete verification.',
            asks ? 'question' : 'verification'
          )
        }
        if (e.conversation) {
          if (
            view.board.nodes.some((x) => x.conversation === e.conversation) ||
            (candidate.conversation && candidate.conversation !== e.conversation)
          ) {
            return cancel('The session ID was reused or changed.', 'identity')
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
            return cancel('Part of the notes did not reach the new chat.', 'arrival')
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
            return cancel('The new chat did not confirm its notes.', 'confirmation')
          }
          verified = true
        }
        // The command has run: Claude wrote it into the chat's file (program-screen.ts, ran).
        if (renaming === 'asked' && e.local) {
          renaming = 'done'
        }
        if (!verified || (n.interactive && e.screenState !== 'ready' && renaming !== 'done')) {
          return
        }
        if (
          !fresh ||
          clients.get(n.id) !== current ||
          n.conversation !== original ||
          busy() ||
          !check.unchanged()
        ) {
          const same = clients.get(n.id) === current && n.conversation === original
          return cancel(same ? WORKING_AGAIN : 'The chat or its assignments changed.')
        }
        // Until here a report goes to the old chat, and the reload begins again. From here on it is
        // refused until the old one is gone: so the name is the last step before that.
        if (candidate.address && renaming !== 'done') {
          if (!renaming) {
            renaming = 'asked'
            try {
              fresh.ask(`/rename ${candidate.address}`)
            } catch {
              return cancel('The new chat did not take its name.', 'name')
            }
          }
          return
        }
        const before = { ...n }
        const left = n.session
        const preference = view.preference
        Object.assign(n, chosen, newChat(n), {
          choice: undefined,
          session: next,
          screen: fresh.screen,
          address: candidate.address,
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
          keeper: candidate.keeper,
          manualStart: undefined,
          swapped: Date.now(),
          reloading: undefined,
          reloadAgain: undefined,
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
          return cancel('Could not save the new chat.', 'board')
        }
        clearAttempts(n)
        launch!.commit(n.id, fresh)
        committed = true
        finish()
        clients.set(n.id, fresh)
        current!.stop()
        host.release(n)
        void goOn(left, check.names)
      }
      launch = candidateStart(
        view,
        candidate,
        () => {
          if (!active() || busy() || original !== n.conversation) {
            throw new Error('The chat changed meanwhile.')
          }
          candidate.coming = undefined
          n.reloading = 'Checking the handover'
          clearTimeout(timer)
          timer = setTimeout(() => cancel('The new chat did not answer.', 'no answer'), ANSWER_MS)
          candidate.address = startsAs(candidate)
          fresh = provider(
            folder,
            target,
            prompt,
            event,
            undefined,
            [],
            () => view.settings,
            view.settings?.codexAutoReview
          )
          return fresh
        },
        (reason) => cancel(reason, 'starting'),
        () => {
          update()
        }
      )
    } catch (error) {
      cancel(COULD_NOT_SAVE + codeOf(error), 'saving', error)
    }
  }
  /** One line of fact for the new chat, so that it goes on. Before every message that waits. */
  async function goOn(left: string | undefined, names: string[]) {
    void dropEarlier(host.root, left)
    if (n.depth < 2) {
      // Without this the next reload starts from this chat's own words only.
      await bindEarlier(host.root, next, n.conversation).catch(() => undefined)
      const missing = await notAttached(n, folder, names).catch(() => names)
      const lost = missing.length
        ? ` Not all of your earlier chat came with the notes. It stands in: ${missing.map((x) => providerPath(folder, join(host.root, x))).join(', ')}`
        : ''
      const text = `${CLOSED}${lost}`
      fact(n, text)
    }
    host.deliver(n)
  }
  const slow = () => cancel('The old chat did not finish the handover.', 'notes')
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
    cancel('Could not request the handover.', 'notes')
  }
}
