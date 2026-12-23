import { freshPrompt, savedTalk } from './fresh-prompt'
import { roleFor } from '../shared/agent-map/roles'
import { cli, roleText } from './runtime'
import { verify } from './commands'
import { hooksOf } from './hooks'
import { folderFits } from './preferences'
import { opens } from './resume'
import { queuedReason, sideOf } from './capacity'
import { scheduleStart, cancelStart } from './start-queue'
import { provider, type Event } from './provider'
import { callerMark } from './heavy-owner'
import type { Chat, Stored, View } from './shared'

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
    again = false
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
        const client = open(n, request, force, again)
        if (n.interactive || n.agent !== 'codex') {
          n.deferred = undefined
        }
        if (n.first) {
          n.first.at = Date.now()
        }
        return client
      },
      silent: () => {
        n.deferred = request
        receive(n, {
          failure: 'Codex did not produce any output. Check the program and try again.'
        })
      },
      failed: (error) =>
        receive(n, { failure: error instanceof Error ? error.message : 'Could not start.' }),
      update
    })
  }
  function open(n: Chat, request: NonNullable<Chat['deferred']>, force: boolean, again: boolean) {
    const { text, returning, files } = request
    n.coming = undefined
    const folder = n.folder || view.folder
    if (!folderFits(folder, view.windows, view.wsl)) {
      throw new Error('Choose a folder in this tab’s system.')
    }
    const role = roleText(roleFor(view.roles, n), folder)
    const resume =
      returning && n.conversation && /^[a-z0-9][a-z0-9_-]{0,180}$/i.test(n.conversation)
        ? n.conversation
        : undefined
    const snapshot = returning ? savedTalk(n) : undefined
    n.reported = undefined
    const prompt = resume || n.interactive ? text : freshPrompt(n, text, role, snapshot)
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
            failure: 'Your saved chat could not reopen. It is still saved. Try again.'
          })
          return
        }
        if (e.restart && !again) {
          client.stop()
          clients.delete(n.id)
          cancelStart(n)
          n.screen = undefined
          launch(n, text, returning, files, force, again || !!e.restart)
          update()
          return
        }
        if (
          e.submitted ||
          (!n.interactive && e.conversation && !request.text && !request.files.length)
        ) {
          n.deferred = undefined
        }
        receive(n, e)
      },
      resume,
      role,
      files,
      hooksOf(view, n, update),
      view.settings?.codexAutoReview
    )
    n.screen = client.screen
    n.ready = false
    clients.set(n.id, client)
    n.callers = [...((returning && n.callers) || []), ...callerMark(client.token)].slice(-8)
    n.line = n.interactive ? 'Opening terminal' : text ? 'Thinking' : 'Ready'
    n.state = n.interactive ? 'Starting' : text ? 'Working' : 'Idle'
    n.end = undefined
    opens(n, returning)
    return client
  }
  return launch
}
