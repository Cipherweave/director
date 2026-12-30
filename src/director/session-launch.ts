import { critical } from './signals'
import { randomUUID } from 'node:crypto'
import { startsAs } from './program-options'
import { roleFor } from '../shared/agent-map/roles'
import { cli, roleText } from './runtime'
import { verify } from './commands'
import { folderFits } from './preferences'
import { opens } from './resume'
import { queuedReason, sideOf } from './capacity'
import { scheduleStart } from './start-queue'
import { provider, type Event } from './provider'
import { callerMark } from './heavy-owner'
import { fact, UPDATED } from './fact-line'
import { tell, type Chat, type Stored, type View } from './shared'
import { newChat } from './worktime'

const MISSING_CHAT = 'The earlier chat was not found.'

export function launcher(
  view: View,
  clients: Map<string, ReturnType<typeof provider>>,
  receive: (node: Chat, event: Event) => void,
  update: () => void
) {
  function launch(
    n: Chat,
    text: string,
    returning = false,
    files: Stored[] = [],
    force = false,
    continueTurn = false
  ) {
    verify(cli)
    if (!view.available.includes(n.agent)) {
      throw new Error('Program unavailable. Check your programs in Connect.')
    }
    const request = n.deferred ?? { text, returning, files }
    if (n.agent === 'codex') {
      n.deferred = request
    }
    n.startSide ??= sideOf(view.wsl)
    scheduleStart(n, {
      check: async () =>
        force || view.settings?.force ? '' : queuedReason(request.returning, view, n),
      start: () => {
        const client = open(n, request, continueTurn)
        if (n.interactive || n.agent !== 'codex') {
          n.deferred = undefined
        }
        if (n.first) {
          n.first.at = Date.now()
        }
        return client
      },
      failed: (error) => {
        receive(n, {
          failure: error instanceof Error ? error.message : 'Could not start.',
          failureKind: returning ? 'chat resume' : 'chat start'
        })
      },
      update
    })
  }
  function open(n: Chat, request: NonNullable<Chat['deferred']>, continueTurn: boolean) {
    const { text, returning, files } = request
    n.coming = undefined
    const folder = n.folder || view.folder
    if (!folderFits(folder, view.windows, view.wsl)) {
      throw new Error('Choose a folder in this tab’s system.')
    }
    const resume =
      returning && n.conversation && /^[a-z0-9][a-z0-9_-]{0,180}$/i.test(n.conversation)
        ? n.conversation
        : undefined
    let missing = returning && !resume && (!!n.conversation || n.messages.length > 0)
    if (missing) {
      critical('chat resume', 'session-launch')
      n.conversation = undefined
      n.session = randomUUID()
      Object.assign(n, newChat(n))
      tell(n, MISSING_CHAT)
    }
    if (returning && n.reported?.model) {
      n.model = n.reported.model
    }
    n.reported = undefined
    const prompt =
      resume || n.interactive || !text
        ? text
        : [roleText(roleFor(view.roles, n), folder), text].filter(Boolean).join('\n\n')
    const client = provider(
      n.folder || view.folder,
      n,
      prompt,
      (e) => {
        if (clients.get(n.id) !== client) {
          return
        }
        if (e.rejected && resume) {
          receive(n, {
            failureKind: 'chat resume',
            failure: 'Your saved chat could not reopen. It is still saved. Try again.'
          })
          return
        }
        if (
          e.submitted ||
          (!n.interactive && e.conversation && !request.text && !request.files.length)
        ) {
          n.deferred = undefined
        }
        receive(n, e)
        if (missing && n.ready && n.line === 'Ready') {
          missing = false
          n.line = MISSING_CHAT
          update()
        }
      },
      resume,
      files,
      () => view.settings,
      view.settings?.codexAutoReview,
      continueTurn && !!resume
    )
    if (continueTurn && resume && n.agent === 'codex') {
      fact(n, UPDATED)
    }
    n.screen = client.screen
    n.ready = false
    n.address = startsAs(n)
    clients.set(n.id, client)
    n.callers = [...((returning && n.callers) || []), ...callerMark(client.token)].slice(-8)
    n.line = missing
      ? MISSING_CHAT
      : n.interactive
        ? 'Opening terminal'
        : text
          ? 'Thinking'
          : 'Ready'
    n.state = n.interactive ? 'Starting' : text ? 'Working' : 'Idle'
    n.end = undefined
    opens(n, returning)
    return client
  }
  return launch
}
