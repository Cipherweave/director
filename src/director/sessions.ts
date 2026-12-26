import { job } from './job-marks'
import { nativeEvents, releaseChildren } from './native'
import { endPartial, reflect, output, settle, properties } from './stream'
import { automaticLimits } from './quota'
import { LIMIT_REACHED } from './terminal-report'
import { reload } from './handover'
import { duringReload } from './handover-during'
import { launcher } from './session-launch'
import { cli, root, roleText } from './runtime'
import { cancelStart } from './start-queue'
import { add, backInQueue, tell, type Chat, type View, type Stored } from './shared'
import type { provider, Event } from './provider'
import { workers } from './workers'
import { sample } from './alerts'
import { preflight as checkRuntime, verify, guidance } from './commands'
import { executor } from './session-commands'
import { unsentStart, enqueue, mustWait, nextQueued, plainWords, typedNow } from './queue'
import { doubtful } from './typed-before'
import { keep, newMark, wordsOf, type By } from './inbox'
import { typable } from './terminal-dialog'
import { queueNews } from './news'
import { quoted, untagged } from './quoted'
import { toTask } from './starts'
import { reopen, turnEnded } from './task'
import { afterEnd, notices } from './notices'
import { wake } from './resume'
import { noteCutOff } from './cut-off'
import { reconnector } from './reconnect'
export { root }
type Client = ReturnType<typeof provider>
type Next = { words?: string }
export { makeChat } from './workers'
export function sessions(
  view: View,
  update: () => void,
  preview = update,
  shared?: ReturnType<typeof automaticLimits>,
  saved?: () => Promise<void>
) {
  const clients = new Map<string, Client>()
  const limits = shared ?? automaticLimits(view, clients, preview)
  const replies = new Map<string, (yes: boolean) => void>()
  const preparing = new Map<string, (e: Event) => void>()
  const swaps = new Map<string, (reason?: string) => void>()
  /** `helpers`: where to look for what lives inside it; whoever closes many looks once for all. */
  function close(n: Chat, helpers?: Chat[]) {
    cancelStart(n)
    n.deferred = unsentStart(n)
    releaseChildren(view, n, update, helpers)
    Object.assign(n, { screen: undefined, ready: false, connectors: undefined })
    if (n.outgoing && !n.deferred) {
      n.queued = backInQueue(n)
      n.outgoing = undefined
    }
    settle(n, true)
    endPartial(n)
    swaps.get(n.id)?.('Closing the session.')
    clients.get(n.id)?.stop()
    clients.delete(n.id)
    replies.delete(n.id)
    const gone = { pending: undefined, coming: undefined, covered: undefined }
    Object.assign(n, { ...gone, ready: false, question: false })
  }
  const report = notices(view, update)
  /** Whoever sent these is told that nobody knows whether they arrived. */
  function unsure(n: Chat, list: { text: string; by?: By }[]) {
    for (const { text, by } of list) {
      const from = view.board.nodes.find((x) => x.id === by?.sender)
      if (from) {
        const what = `${quoted(n.name)} may not have your message ${quoted(text, 80)}: not confirmed.`
        queueNews(from, `${what} It is not sent again. Ask before you repeat it.`, true)
      }
    }
  }
  const probes = new Set<string>()
  const preflight = (ms?: number) => checkRuntime(view, probes, ms)
  function receive(n: Chat, e: Event) {
    job('program event', () => heard(n, e))
  }
  function heard(n: Chat, e: Event) {
    if (duringReload(n, e, swaps, preparing, view, update)) {
      return
    }
    if (e.conversation) {
      n.conversation = e.conversation
    }
    if (e.native) {
      nativeEvents(n, view, e.native, update)
    }
    if (e.cleared) {
      tell(n, 'New conversation. The earlier one is saved.')
    }
    unsure(n, [...(e.unsure ?? []), ...(e.lost === 'again' && n.outgoing ? [n.outgoing] : [])])
    reflect(view, n, e)
    if (n.interactive && n.agent === 'claude' && e.conversation && !e.say) {
      limits.refresh(view, clients, n.folder || view.folder)
    }
    output(n, e)
    if (e.delta) {
      preview()
      return
    }
    properties(n, e)
    if (e.question && e.answer) {
      if (replies.has(n.id)) {
        e.answer(false)
        return
      }
      replies.set(n.id, e.answer)
      n.pending = e.question
      n.question = true
      n.state = 'Waiting for you'
    }
    if (e.done && !n.question) {
      n.completedTurn = true
      limits.refresh(view, clients)
      if (e.trouble === LIMIT_REACHED) {
        limits.reached(n.agent)
      }
      turnEnded(view.board, n, e.trouble, report.tell)
    }
    if (!e.failure) {
      deliver(n)
    }
    if (e.failure) {
      const [working, asked, up] = [n.state === 'Working' || !!n.outgoing, !!n.question, !!n.ready]
      noteCutOff(view.board.nodes, n)
      close(n)
      if (reconnect.took(n, e, working || asked)) {
        update()
        return
      }
      Object.assign(n, {
        state: n.interactive || n.deferred ? 'Paused' : 'Failed',
        line: e.failure
      })
      tell(n, e.failure)
      afterEnd(n, working, e.failure, report.tell, () => wake([n], { launch, say }, update), up)
    }
    update()
  }
  const launch = launcher(view, clients, receive, update)
  const reconnect = reconnector(view, {
    connect: () => checkRuntime(view, probes, 20000),
    launch,
    say,
    update,
    tell: report.tell
  })
  const deliver = (n: Chat) => {
    const inbox = clients.get(n.id)?.inbox
    inbox?.flush()
    unsure(n, doubtful(n))
    nextQueued(
      n,
      // One for the inbox goes there, as long as there is one.
      (q) => !clients.has(n.id) || (!!q.by && !!inbox?.takes()) || mustWait(n, swaps.has(n.id)),
      (q) => say(n, q.text, q.from, q.files, q.by, q)
    )
  }
  /** `by`: another agent says it, so the program gets it at once. `q`: it waited, maybe typed before. */
  function say(n: Chat, text: string, from = 'You', files: Stored[] = [], by?: By, q?: Next) {
    if (n.closing || n.removed || n.helper) {
      throw new Error('This chat is read only.')
    }
    if (toTask(n, text, from)) {
      update()
      return { queued: true }
    }
    const session = clients.get(n.id)
    if (by && !q && !files.length && session?.inbox?.takes()) {
      reopen(n, from)
      keep(n, text, from, by)
      session.inbox.flush()
      void saved?.()
      update()
      return { queued: false }
    }
    by &&= { ...by, id: by.id ?? newMark() }
    // An earlier one that is still to be typed goes first.
    const later = !q && typedNow(n) && !!n.queued?.some((x) => !x.by || !session?.inbox?.takes())
    if (n.deferred || (session && (later || mustWait(n, swaps.has(n.id))))) {
      enqueue(n, text, from, files, n.interactive ? by : undefined)
      deliver(n)
      update()
      void saved?.()
      return { queued: true }
    }
    n.reloadError = undefined
    reopen(n, from)
    // Only the person's own words may be a command. An agent's say who sends them.
    const words = !n.interactive
      ? from === 'You'
        ? text
        : untagged(text)
      : // Another agent's message, as an older version may have kept it. A waiting start's words have
        // no sender with them: they can hold what the person added, and stay as they were.
        ((by && q?.words ? untagged(q.words) : q?.words) ??
        typable(by ? wordsOf({ ...by, text }) : from === 'You' ? text : plainWords(text, from)))
    if (session) {
      session.ask(
        !n.interactive && !n.parent && view.draft
          ? [roleText(view.roles.director, view.folder), text].filter(Boolean).join('\n\n')
          : words,
        files
      )
    } else {
      launch(n, words, !view.draft || !!n.parent, files)
    }
    Object.assign(n, { end: undefined, restored: false, retired: false, archived: false })
    n.held = n.cut = undefined
    if (n.interactive) {
      const at = Date.now()
      n.outgoing = { text: text.replace(/\r\n?/g, '\n'), from, files, by, at }
      if (words !== text) {
        n.outgoing.words = words
      }
      // Typed while it works: it goes on working, on the map too.
      if (n.coming !== 'queued' && n.state !== 'Working') {
        n.state = 'Waiting'
        n.line = 'Sending…'
      }
      update()
      // On the disk at once: an app that is killed now must know of it.
      void saved?.()
      return { queued: n.coming === 'queued' }
    }
    n.notes = n.computer = undefined
    if (n.coming !== 'queued') {
      n.state = 'Working'
      n.line = 'Thinking'
    }
    if (!n.parent) {
      view.draft = false
    }
    add(n, text, from)
    if (files.length) {
      n.messages.at(-1)!.files = files
    }
    update()
    return { queued: n.coming === 'queued' }
  }
  function answer(n: Chat, yes: boolean) {
    const respond = replies.get(n.id)
    if (respond) {
      replies.delete(n.id)
      Object.assign(n, { question: false, pending: undefined, state: 'Working' })
      respond(yes)
      update()
    }
  }
  // Reload waits for helpers at work; that rule lives with the window's own actions.
  let reloader: (n: Chat) => unknown = () => undefined
  const team = workers(
    view,
    update,
    clients,
    launch,
    say,
    close,
    (id) => swaps.has(id),
    (n) => reloader(n),
    report,
    saved
  )
  const execute = executor(
    view,
    clients,
    probes,
    (id) => swaps.has(id),
    () => team,
    update,
    launch
  )
  return {
    team,
    reconnect,
    reloadBy: (act: typeof reloader) => void (reloader = act),
    close,
    limits,
    launch,
    say,
    deliver,
    answer,
    reload: (n: Chat, options?: View['preference'], stop = false) =>
      reload(
        n,
        {
          swaps,
          preparing,
          verify: () => verify(cli),
          deliver,
          clients,
          view,
          update,
          receive,
          release: (node) => releaseChildren(view, node, update),
          root
        },
        options,
        stop
      ),
    execute: (args: string[], token?: string) =>
      execute(args, token).catch((e: unknown) => {
        throw guidance(args[1], e)
      }),
    sample: () => sample(view, update),
    preflight,
    owns: (token: string) =>
      probes.has(token) || [...clients.values()].some((c) => c.token === token),
    clients,
    active: (id: string) =>
      clients.has(id) || view.board.nodes.some((n) => n.id === id && n.coming === 'queued'),
    changing: (id: string) => swaps.has(id)
  }
}
