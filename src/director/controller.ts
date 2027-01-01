import { critical } from './signals'
import { measuredDirectorData } from './footprint'
import { computerShares, metricOf } from '../main/memory/computer-shares'
import { historyPage } from './history'
import { subPage } from './sub-transcript'
import { effortFor } from './model-choices'
import { preview as imagePreview, saveUploads } from './upload'
import { account } from './accounts'
import type { BrowserWindow } from 'electron'
import { recordSample } from './sample-record'
import type { View, Command } from './shared'
import { sessions } from './sessions'
import { catalog, validateModel } from './catalog'
import { open } from './starts'
import { lifecycle } from './lifecycle'
import { holdQueued, notSent, rewrite, unqueue } from './queue'
import { canContinue, wake } from './resume'
import { attachChat } from './attach'
import { holding, holdingText, holds, openHelpers, reloadGate } from './reload-wait'
import { chooseFolder, about } from './setup'
import { discover, portable, root } from './runtime'
import { startDisk } from './start-disk'
import { lookAgain } from './comeback'
import type { automaticLimits } from './quota'

export function controller(
  view: View,
  win: BrowserWindow,
  update: () => void,
  preview: () => void,
  limits: ReturnType<typeof automaticLimits>,
  saved: () => Promise<void>
) {
  const host = sessions(view, update, preview, limits, saved)
  const jobs = lifecycle(view, host, update, preview, win)
  const gate = reloadGate(
    view,
    (n, stop) => host.reload(n, undefined, stop),
    (n) => !host.active(n.id) || host.changing(n.id),
    update
  )
  host.reloadBy((n, force) => gate.request(n, force ? 'now' : ''))

  const checking = !portable && process.argv.includes('--director-live-check')
  async function act(c: Command) {
    const n = view.board.nodes.find((x) => x.id === c.id)
    const text = c.text?.trim() ?? ''
    if (n?.archived && !['select', 'history'].includes(c.action)) {
      throw new Error('This chat is read only.')
    }
    if ((n?.closing || n?.removed) && !['select', 'remove'].includes(c.action)) {
      throw new Error('Closing this Manager.')
    }
    if ((c.action === 'configure' || c.action === 'manager') && c.agent && c.model) {
      await validateModel(view, c.agent, c.model)
    }
    switch (c.action) {
      case 'history':
        if (n?.helper === 'Provider') {
          return subPage(n, view, c)
        }
        return n ? historyPage(n, n.folder || view.folder, c.before) : undefined
      case 'account':
        return c.agent ? account(view, c.agent) : undefined
      case 'models':
        return c.agent ? catalog(view, c.agent) : []
      case 'limits':
        return c.agent ? host.limits.request(c.agent, true) : undefined
      case 'manager': {
        await host.preflight()
        return host.team.start(view.board.nodes[0], c)
      }
      case 'attachChat':
        await host.preflight()
        await attachChat(view, host.launch, c.name, c.text)
        break
      case 'remove':
        // The map asked already when it was working.
        return n ? host.team.control.end(n, true) : undefined
      case 'rename':
        return n ? host.team.control.label(n, text) : undefined
      case 'agentPause':
      case 'agentResume':
      case 'agentStop':
        // The agents page: one agent, the same steps the Director has by command.
        return n
          ? host.team.control.person(
              n,
              c.action.slice(5).toLowerCase() as 'pause' | 'resume' | 'stop'
            )
          : undefined
      case 'recall':
        // Older remote clients can still select a previously folded manager.
        break
      case 'breakdown': {
        const metric = metricOf(text)
        const drive = metric === 'disk' ? await startDisk(view.folder || root) : undefined
        return computerShares(metric, view.board.nodes, measuredDirectorData(), drive)
      }
      case 'sample': {
        const data = await host.sample()
        if (checking) {
          await recordSample(data)
        }
        return data
      }
      case 'folder':
        await chooseFolder(view, win, text)
        if (view.folder && !view.terminal) {
          await jobs.prepare(c)
        }
        host.limits.refresh()
        break
      case 'about':
        return about()
      case 'connect':
        if (view.board.nodes.length && !view.draft) {
          throw new Error('Start a new run first.')
        }
        await discover({ ...view, folder: '' }, text ? text === 'ubuntu' : !!view.wsl).then(
          (next) => Object.assign(view, next)
        )
        for (const x of view.board.nodes) {
          host.close(x)
        }
        view.board.nodes = []
        view.selected = undefined
        view.folder = ''
        view.error = undefined
        break
      case 'configure': {
        // The pickers are the same in every panel: they change the agent whose panel it is.
        const first = view.board.nodes[0]
        const chosen = n?.parent ? n : first
        const draft = view.draft && !chosen?.parent
        if (!c.agent || !view.available.includes(c.agent)) {
          throw new Error('Choose an available provider.')
        }
        const options = {
          agent: c.agent,
          model: c.model ?? '',
          effort: effortFor(c.model ?? '', c.agent, c.effort)
        }
        // A helper that waits to start has no session yet: it only takes the choice.
        if (chosen && !draft && !(chosen.parent && chosen.task?.waits)) {
          // A new model means a new session: the same rule as Reload, helpers are never cut off.
          const held = holding(view.board.nodes, chosen)
          if (holds(held)) {
            throw new Error(`${holdingText(held)}. Change the model when that is over.`)
          }
          host.reload(chosen, options)
          return
        }
        if (chosen) {
          Object.assign(chosen, options)
        }
        if (chosen?.parent) {
          return
        }
        view.preference = options
        await jobs.prepare(c)
        break
      }
      case 'warm':
      case 'start':
        await jobs.prepare(c)
        if (
          text &&
          c.action === 'start' &&
          !view.launchError &&
          view.draft &&
          view.board.nodes.length
        ) {
          host.say(view.board.nodes[0], text)
        }
        break
      case 'select':
        if (n) {
          jobs.select(n.id)
        }
        break
      case 'stop':
        if (n) {
          host.close(n)
          n.state = n.interactive || n.deferred ? 'Paused' : 'Stopped'
          n.line = ''
          n.held = true
        }
        break
      case 'preview': {
        const file = view.board.nodes
          .flatMap((x) => [
            ...(x.outgoing?.files ?? []),
            ...x.messages.flatMap((m) => m.files ?? [])
          ])
          .find((f) => f.key === text && f.type.startsWith('image/'))
        if (file) {
          return imagePreview(file)
        }
        throw new Error('Image unavailable.')
      }
      case 'startAnyway':
        if (n && n.id === view.selected && n.manualStart && n.keeper?.state === 'waiting') {
          await host.startAnyway(n)
        }
        break
      case 'retryTerminal': {
        const stalled = () =>
          n?.screen &&
          n.screen === c.text &&
          !n.question &&
          !n.ready &&
          (n.state === 'Connection lost' || (n.coming === 'opens' && !!n.terminalIssue))
        if (!n || !stalled()) {
          return
        }
        await host.preflight()
        if (!stalled()) {
          return
        }
        host.close(n)
        host.launch(n, '', !!n.conversation)
        break
      }
      case 'retrySubmit': {
        const client = n && host.clients.get(n.id)
        if (
          !n?.outgoing?.failed ||
          !client ||
          !('retry' in client) ||
          n.question ||
          n.screen !== c.text
        ) {
          throw new Error('Check the message in Terminal.')
        }
        client.retry()
        break
      }
      case 'send': {
        const no = notSent(text, n, c.phone)
        if (no) {
          throw new Error(no)
        }
        if (n && (text || c.files?.length)) {
          if (!n.parent && view.draft && !host.active(n.id)) {
            await jobs.prepare(c)
            if (view.launchError) {
              update()
              throw new Error(view.launchError)
            }
          }
          try {
            const files = await saveUploads(n.session ?? n.id, c.files)
            host.say(n, n.interactive && n.agent === 'claude' ? (c.text ?? '') : text, 'You', files)
          } catch (error) {
            if (!n.closing && !n.removed && !n.archived && !n.helper) {
              critical('message failed', 'controller', error)
            }
            throw error
          }
        }
        break
      }
      case 'typing':
        if (n) {
          if (text === 'present' || text === 'empty') n.draftPending = text === 'present'
          else n.typedAt = Date.now()
        }
        return
      case 'unqueue':
        if (n && unqueue(n, Number(text))) {
          update()
        }
        break
      case 'holdQueue':
        if (n) {
          holdQueued(n, Number(c.name), text === 'yes')
          host.deliver(n)
        }
        break
      case 'requeue': {
        const kept = !!n && rewrite(n, Number(c.name), text)
        if (n) {
          host.deliver(n)
        }
        update()
        return { kept }
      }
      case 'answer':
        if (n) {
          host.answer(n, text === 'yes')
        }
        break
      case 'reload':
        if (n) {
          if (view.draft && !n.parent) {
            await jobs.prepare(c)
          } else {
            // Waits for working helpers unless the person chose to stop them ('now').
            const result = gate.request(n, text)
            update()
            return result
          }
        }
        break
      case 'optimize':
        return jobs.optimize()
      case 'cancel':
        jobs.stop()
        break
      case 'optimizeSettings':
        return jobs.settings(c)
      case 'trimUbuntu':
      case 'removeUpdates':
      case 'approve':
        return jobs.approve(c)
      case 'continue': {
        if (n && canContinue(n) && (await lookAgain(view, n, host.preflight, update))) {
          n.manualStart = true
          wake([n], host, update)
        }
        return
      }
    }
    update()
  }
  function stop() {
    open.delete(view)
    jobs.stop()
    host.reconnect.drop()
    // Searching the whole board for each of its agents took most of a minute on a long used one.
    const helpers = openHelpers(view.board.nodes)
    for (const n of view.board.nodes) {
      host.close(n, helpers)
      n.restored = true
    }
  }
  return {
    view,
    host,
    jobs: { ...jobs, sweep: () => (jobs.sweep(), gate.tick()) },
    act,
    stop
  }
}
