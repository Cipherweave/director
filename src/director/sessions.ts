import { waitingText } from '../shared/agent-map/keeper'
import { reloadNoticed } from './reload-wait'
import { critical } from './signals'
import { finishActivity, mayWake, wakeManagers } from './manager-finish'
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
import { turnAnswer } from './answer'
import { typable } from './terminal-dialog'
import { APP, cutOff, dropFacts } from './fact-line'
import { untagged } from './quoted'
import { toTask } from './starts'
import { reopen, turnEnded } from './task'
import { recordEnd } from './notices'
import { reconnector } from './reconnect'
import { newChat } from './worktime'
export { root }
type Client = ReturnType<typeof provider>
type Next = { words?: string; fact?: true }
const wakeAuthor = APP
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
    discardWakes(n, true)
    cancelStart(n)
    n.keeper = undefined
    n.startWait = undefined
    n.manualStart = undefined
    n.deferred = unsentStart(n)
    releaseChildren(view, n, update, helpers)
    Object.assign(n, { screen: undefined, ready: false, address: undefined, connectors: undefined })
    if (n.outgoing && !n.deferred) {
      if (n.outgoing.from !== wakeAuthor) n.queued = backInQueue(n)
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
  const probes = new Set<string>()
  const preflight = (ms?: number) => checkRuntime(view, probes, ms)
  function receive(n: Chat, e: Event) {
    job('program event', () => heard(n, e))
  }
  function heard(n: Chat, e: Event) {
    if (duringReload(n, e, swaps, preparing, view, update)) {
      return
    }
    if (e.keeper) {
      const wasOpening = n.state === 'Starting'
      n.keeper = e.keeper
      if (e.keeper.state === 'waiting') {
        n.state = 'Starting'
        n.startWait = n.line = waitingText(e.keeper)
      } else if (wasOpening) {
        n.startWait = undefined
        n.state =
          n.interactive || e.keeper.state !== 'running'
            ? 'Starting'
            : n.outgoing || n.deferred?.text
              ? 'Working'
              : 'Idle'
        n.line =
          n.state === 'Starting' ? 'Opening terminal' : n.state === 'Working' ? 'Thinking' : 'Ready'
      }
      update()
      return
    }
    if (e.interrupted) {
      n.escaped = true
    } else if (e.user != null) {
      n.escaped = undefined
    }
    if (e.interrupted || e.failure || e.trouble) discardWakes(n)
    if (e.conversation) {
      n.conversation = e.conversation
    }
    if (e.native) {
      nativeEvents(n, view, e.native, update)
    }
    if (e.cleared) {
      Object.assign(n, newChat(n))
      tell(n, 'New conversation. The earlier one is saved.')
    }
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
    turnAnswer(n, e)
    if (e.finished) {
      stepped(n)
    }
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
      reloadNoticed(n)
      limits.refresh(view, clients)
      if (e.trouble === LIMIT_REACHED) {
        limits.reached(n.agent)
      }
      turnEnded(n, e.trouble)
    }
    if (!e.failure) {
      deliver(n)
    }
    if (e.failure) {
      if (!e.interrupted && !e.expectedEnd && !n.closing && !n.removed && !n.archived) {
        critical(e.failureKind ?? (n.ready ? 'chat ended' : 'chat start'), 'sessions')
        if (n.outgoing) critical('message failed', 'sessions')
      }
      const busy = n.state === 'Working' || !!n.outgoing || !!n.question
      const cut = cutOff(n, busy)
      close(n)
      n.end = Date.now()
      n.cut ||= cut
      if (!reconnect.took(n, e, busy)) {
        recordEnd(n, e.failure, n.end)
      }
    }
    update()
  }
  const launch = launcher(view, clients, receive, update)
  const reconnect = reconnector(view, {
    connect: () => checkRuntime(view, probes, 20000),
    launch,
    update
  })
  function discardWakes(n: Chat, over = false) {
    finishActivity(n, 'Interrupt')
    dropFacts(n, over)
    if (n.queued?.some((q) => q.from === wakeAuthor)) {
      n.queued = n.queued.filter((q) => q.from !== wakeAuthor)
    }
  }
  /** Its prompt stands there, empty, and nobody is typing: the app's own line may go in. */
  function promptFree(n: Chat) {
    const session = clients.get(n.id)
    return (
      !!session &&
      (n.state === 'Idle' || n.state === 'Done') &&
      !n.deferred &&
      !n.draftPending &&
      !n.writing &&
      !(n.typedAt && Date.now() - n.typedAt < 15_000) &&
      (!n.interactive || ('canWake' in session && session.canWake()))
    )
  }
  const wakePromptFree = (n: Chat) => mayWake(n) && promptFree(n)
  const deliver = (n: Chat) => {
    nextQueued(
      n,
      (q) =>
        !clients.has(n.id) ||
        mustWait(n, swaps.has(n.id)) ||
        (q.from === wakeAuthor && !(q.fact ? promptFree(n) : wakePromptFree(n))),
      (q) => say(n, q.text, q.from, q.files, q)
    )
  }
  /** The person's own words, typed as they are. `q`: they waited, maybe typed before. */
  function say(n: Chat, text: string, from = 'You', files: Stored[] = [], q?: Next) {
    if (n.closing || n.removed || n.helper) {
      throw new Error('This chat is read only.')
    }
    if (toTask(n, text, from)) {
      update()
      return { queued: true }
    }
    const session = clients.get(n.id)
    // An earlier one that is still to be typed goes first.
    const later = !q && typedNow(n) && !!n.queued?.some((x) => !x.stays)
    if (n.deferred || (session && (later || mustWait(n, swaps.has(n.id))))) {
      enqueue(n, text, from, files)
      deliver(n)
      update()
      void saved?.()
      return { queued: true }
    }
    reopen(n)
    // Only the person's own words may be a command.
    const words = !n.interactive
      ? from === 'You'
        ? text
        : untagged(text)
      : (q?.words ?? typable(from === 'You' ? text : plainWords(text, from)))
    if (session) {
      session.ask(
        !n.interactive && !n.parent && view.draft
          ? [roleText(view.roles.director, view.folder), text].filter(Boolean).join('\n\n')
          : words,
        files
      )
    } else {
      n.manualStart = from === 'You' && !view.remote
      launch(n, words, !view.draft || !!n.parent, files)
    }
    Object.assign(n, { end: undefined, restored: false, retired: false, archived: false })
    n.held = n.cut = undefined
    if (n.interactive) {
      const at = Date.now()
      n.outgoing = { text: text.replace(/\r\n?/g, '\n'), from, files, at }
      if (q?.fact) {
        n.outgoing.fact = true
      }
      if (words !== text) {
        n.outgoing.words = words
      }
      // Typed while it works: it goes on working, on the map too.
      if (n.state !== 'Working') {
        n.state = 'Waiting'
        n.line = 'Sending…'
      }
      update()
      // On the disk at once: an app that is killed now must know of it.
      void saved?.()
      return { queued: false }
    }
    n.notes = n.computer = undefined
    n.state = 'Working'
    n.line = 'Thinking'
    if (!n.parent) {
      view.draft = false
    }
    add(n, text, from)
    if (files.length) {
      n.messages.at(-1)!.files = files
    }
    update()
    return { queued: false }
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
  let reloader: (n: Chat, force?: boolean) => unknown = () => undefined
  let stepped: (n: Chat) => void = () => undefined
  const team = workers(
    view,
    update,
    clients,
    launch,
    close,
    (id) => swaps.has(id),
    (n, force) => reloader(n, force)
  )
  function wake() {
    for (const n of view.board.nodes) {
      if (n.queued?.some((q) => q.from === wakeAuthor && !q.stays)) deliver(n)
    }
    wakeManagers(
      view.board,
      (n) => wakePromptFree(n) && !n.queued?.length && !mustWait(n, swaps.has(n.id)),
      (n, line) => {
        enqueue(n, line, wakeAuthor)
        deliver(n)
        update()
        return true
      }
    )
  }
  const execute = executor(
    view,
    clients,
    probes,
    (id) => swaps.has(id),
    () => team,
    update
  )
  return {
    team,
    reconnect,
    reloadBy: (act: typeof reloader) => void (reloader = act),
    steppedBy: (act: typeof stepped) => void (stepped = act),
    close,
    limits,
    launch,
    startAnyway: launch.startAnyway,
    promptFree,
    say,
    deliver,
    wake,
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
    active: (id: string) => clients.has(id),
    changing: (id: string) => swaps.has(id)
  }
}
