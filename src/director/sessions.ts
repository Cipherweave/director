import { nativeEvents, releaseChildren } from './native'
import { endPartial, reflect, output, settle, properties } from './stream'
import { automaticLimits } from './quota'
import { LIMIT_REACHED } from './terminal-report'
import { reload } from './handover'
import { duringReload } from './handover-during'
import { launcher } from './session-launch'
import { cli, root, roleText } from './runtime'
import { cancelStart } from './start-queue'
import { add, tell, type Chat, type View, type Stored } from './shared'
import type { provider, Event } from './provider'
import { workers } from './workers'
import { sample } from './alerts'
import { preflight as checkRuntime, verify, guidance } from './commands'
import { executor } from './session-commands'
import { unsentStart, enqueue, mustWait, nextQueued } from './queue'
import { toTask } from './starts'
import { reopen, turnEnded } from './task'
import { afterEnd, notices } from './notices'
import { wake } from './resume'
import { noteCutOff } from './cut-off'
import { reconnector } from './reconnect'
export { root }
type Client = ReturnType<typeof provider>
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
  function close(n: Chat) {
    cancelStart(n)
    n.deferred = unsentStart(n)
    releaseChildren(view, n, update)
    Object.assign(n, { screen: undefined, ready: false, connectors: undefined })
    if (n.outgoing && !n.deferred) {
      n.outgoing.failed = true
    }
    settle(n, true)
    endPartial(n)
    swaps.get(n.id)?.('Closing the session.')
    clients.get(n.id)?.stop()
    clients.delete(n.id)
    replies.delete(n.id)
    const gone = { pending: undefined, connectors: undefined, coming: undefined }
    Object.assign(n, { ...gone, ready: false, question: false })
  }
  const report = notices(view, update)
  const probes = new Set<string>()
  const preflight = (ms?: number) => checkRuntime(view, probes, ms)
  function receive(n: Chat, e: Event) {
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
  const deliver = (n: Chat) =>
    nextQueued(n, !clients.has(n.id) || mustWait(n, swaps.has(n.id)), (q) =>
      say(n, q.text, q.from, q.files)
    )
  function say(n: Chat, text: string, from = 'You', files: Stored[] = []) {
    if (n.closing || n.removed || n.helper) {
      throw new Error('This chat is read only.')
    }
    if (toTask(n, text, from)) {
      update()
      return { queued: true }
    }
    const session = clients.get(n.id)
    if (n.deferred || (session && mustWait(n, swaps.has(n.id)))) {
      // Busy is not a dialog: the message waits and goes in at the next idle prompt.
      enqueue(n, text, from, files)
      update()
      return { queued: true }
    }
    n.reloadError = undefined
    reopen(n, from)
    if (session) {
      session.ask(
        !n.interactive && !n.parent && view.draft
          ? [roleText(view.roles.director, view.folder), text].filter(Boolean).join('\n\n')
          : text,
        files
      )
    } else {
      launch(n, text, !view.draft || !!n.parent, files)
    }
    Object.assign(n, { end: undefined, restored: false, retired: false, archived: false })
    n.held = n.cut = undefined
    if (n.interactive) {
      n.outgoing = { text: text.replace(/\r\n?/g, '\n'), from, files }
      if (n.coming !== 'queued') {
        n.state = 'Waiting'
        n.line = 'Sending…'
      }
      update()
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
