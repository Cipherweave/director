import { job } from './job-marks'
import { openHelpers } from './reload-wait'
import { watchRows } from './row-facts'
import type { BrowserWindow } from 'electron'
import { helperError } from './commands'
import { checkStart, CapacityError } from './capacity'
import { inTerminal } from './preferences'
import { effortFor, type View, type Command } from './shared'
import { optimizer } from './optimize'
import { freshConversation } from './handover-data'
import { makeChat, type sessions } from './sessions'

export function lifecycle(
  view: View,
  host: ReturnType<typeof sessions>,
  update: () => void,
  preview: () => void,
  win: BrowserWindow
) {
  let resumeId: string | undefined
  async function prepare(c: Command) {
    if (view.terminal || !view.folder || (view.board.nodes.length && !view.draft)) {
      return
    }
    const old = view.board.nodes[0]
    const wanted =
      c.action === 'warm' &&
      c.agent === 'claude' &&
      c.text &&
      /^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i.test(c.text)
        ? c.text
        : undefined
    // A plain warm keeps the earlier choice; one that names a session always wins.
    if (!old || c.action !== 'warm' || wanted) {
      resumeId = wanted
    }
    if (old && wanted && old.conversation !== wanted) {
      // Another conversation takes this tab: nothing of the earlier one may follow it, into
      // the chat, the checklist or a later handover.
      const helpers = openHelpers(view.board.nodes)
      for (const x of view.board.nodes.slice(1)) {
        host.close(x, helpers)
      }
      freshConversation(old)
      view.board.nodes = [old]
      view.board.areas = []
    }
    const pref = c.agent ? c : (old ?? view.preference)
    const agent =
      pref?.agent && view.available.includes(pref.agent) ? pref.agent : view.available[0]
    if (!agent) {
      return
    }
    const model = pref?.agent === agent ? (pref.model ?? '') : ''
    const exact = pref?.agent === agent ? pref.exact : undefined
    const director = old ?? makeChat('Director', agent, model)
    if (!old) {
      director.interactive = inTerminal(view.settings)
    }
    if (old) {
      host.close(old)
    } else {
      view.board.nodes.push(director)
    }
    Object.assign(director, {
      agent,
      model,
      exact,
      effort: effortFor(model, agent, pref?.effort),
      conversation: resumeId,
      state: 'Starting',
      line: 'Opening terminal',
      restored: false
    })
    view.draft = true
    view.blocked = undefined
    view.launchError = undefined
    view.preference = { agent, model, exact, effort: effortFor(model, agent, pref?.effort) }
    view.selected = director.id
    preview()
    try {
      await host.preflight()
      const admitted = await checkStart(c.force || view.settings?.force, true, {
        id: director.id,
        agent,
        model,
        project: view.folder,
        side: view.wsl ? 'ubuntu' : undefined
      })
      director.slot = admitted?.slot
      director.startSide = admitted?.side
      if (win.isDestroyed()) {
        host.close(director)
        return
      }
      if (director.conversation) {
        director.interactive = true
        view.draft = false
      }
      host.launch(director, '', !!director.conversation, [], c.force)
    } catch (err) {
      view.draft = true
      if (err instanceof CapacityError) {
        // A refusal means nothing started: the pane offers "Start anyway", the row is not Failed.
        director.state = 'Idle'
        view.blocked = err.message
        director.line = view.blocked
      } else {
        director.state = 'Failed'
        view.launchError =
          err instanceof Error && err.message === helperError
            ? helperError
            : 'The program could not start.'
        director.line = view.launchError
      }
    }
  }
  function sweep() {
    job('sweep', sweepAll)
  }
  function sweepAll() {
    host.team.tick()
    if (watchRows(view.board)) {
      update()
    }
  }
  return {
    prepare,
    sweep,
    ...optimizer(view, host, update),
    select: (id: string) => {
      view.selected = id
    }
  }
}
