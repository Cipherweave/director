import { effortFor } from './shared'
import { preview as imagePreview } from './upload'
import { account } from './accounts'
import { clipboard, type BrowserWindow } from 'electron'
import { join } from 'node:path'
import { writeFileSync } from 'node:fs'
import { installation, type View, type Command, known } from './shared'
import { makeChat, root, sessions } from './sessions'
import { catalog, validateModel } from './catalog'
import { checkStart } from './capacity'
import { lifecycle } from './lifecycle'
import { chooseFolder, about } from './setup'
import { discover, portable } from './runtime'
import type { automaticLimits } from './quota'

export function controller(
  view: View,
  win: BrowserWindow,
  update: () => void,
  preview: () => void,
  limits: ReturnType<typeof automaticLimits>
) {
  const host = sessions(view, update, preview, limits)
  const jobs = lifecycle(view, host, update)

  const checking = !portable && process.argv.includes('--director-live-check')
  async function prepare(c: Command) {
    if (view.terminal || !view.folder || (view.board.nodes.length && !view.draft)) {
      return
    }
    const old = view.board.nodes[0]
    const pref = c.agent ? c : (old ?? view.preference)
    const agent =
      pref?.agent && view.available.includes(pref.agent) ? pref.agent : view.available[0]
    if (!agent) {
      return
    }
    const model = pref?.agent === agent ? (pref.model ?? '') : known[agent][0].id
    const director = old ?? makeChat('Director', agent, model)
    if (!old) {
      director.interactive = view.settings?.realTerminal !== false
    }
    if (old) {
      host.close(old)
    } else {
      view.board.nodes.push(director)
    }
    Object.assign(director, {
      agent,
      model,
      effort: effortFor(model, agent, pref?.effort),
      conversation:
        c.action === 'warm' &&
        c.agent === 'claude' &&
        !old &&
        c.text &&
        /^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i.test(c.text)
          ? c.text
          : undefined,
      state: 'Idle',
      line: 'Ready',
      restored: false
    })
    view.draft = true
    view.blocked = undefined
    view.preference = { agent, model, effort: effortFor(model, agent, pref?.effort) }
    jobs.select(director.id)
    try {
      await host.preflight()
      await checkStart(c.force || view.settings?.force)
      if (win.isDestroyed()) {
        return
      }
      if (director.conversation) {
        director.interactive = true
        view.draft = false
      }
      host.launch(director, '', !!director.conversation)
    } catch (err) {
      view.blocked = err instanceof Error ? err.message : 'Unable to start the provider.'
    }
  }
  async function act(c: Command) {
    const n = view.board.nodes.find((x) => x.id === c.id)
    const text = c.text?.trim() ?? ''
    if ((n?.closing || n?.removed) && c.action !== 'select') {
      throw new Error('Closing this Manager.')
    }
    if ((c.action === 'configure' || c.action === 'manager') && c.agent && c.model) {
      await validateModel(view, c.agent, c.model)
    }
    switch (c.action) {
      case 'account':
        return c.agent ? account(view, c.agent) : undefined
      case 'models':
        return c.agent ? catalog(view, c.agent) : []
      case 'limits':
        return c.agent ? host.limits.request(c.agent) : undefined
      case 'install':
        if (c.agent) {
          await clipboard.writeText(installation(view)[c.agent])
        }
        return
      case 'manager': {
        await host.preflight()
        return host.team.start(view.board.nodes[0], c)
      }
      case 'remove':
        return n ? host.team.remove(n) : undefined
      case 'sample': {
        const data = await host.sample()
        if (checking) {
          const { at, windows, wsl, memory, disk, gpu, cpu } = data
          writeFileSync(
            join(root, 'counters.json'),
            JSON.stringify({ at, windows, wsl, memory, disk, gpu, cpu }),
            { mode: 0o600 }
          )
        }
        return data
      }
      case 'folder':
        await chooseFolder(view, win, text)
        if (view.folder && !view.terminal) {
          await prepare(c)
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
        const first = view.board.nodes[0]
        if (!c.agent || !view.available.includes(c.agent)) {
          throw new Error('Choose an available provider.')
        }
        const options = {
          agent: c.agent,
          model: c.model ?? '',
          effort: effortFor(c.model ?? '', c.agent, c.effort)
        }
        if (first && !view.draft) {
          host.reload(first, options)
          return
        }
        if (first) {
          Object.assign(first, options)
        }
        view.preference = options
        await prepare(c)
        break
      }
      case 'warm':
      case 'start':
        await prepare(c)
        if (text && c.action === 'start' && !view.blocked && view.draft) {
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
          n.state = n.interactive ? 'Paused' : 'Stopped'
          n.line = 'Stopped'
        }
        break
      case 'preview': {
        const file = view.board.nodes
          .flatMap((x) => x.messages)
          .flatMap((m) => m.files ?? [])
          .find((f) => f.key === text && f.type.startsWith('image/'))
        if (file) {
          return imagePreview(file)
        }
        throw new Error('Image unavailable.')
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
      case 'send':
        if (text.startsWith('/')) {
          throw new Error('Use the command menu in Chat.')
        }
        if (n && (text || c.files?.length)) {
          if (!n.parent && view.draft && !host.active(n.id)) {
            await prepare(c)
            if (view.blocked) {
              update()
              throw new Error(view.blocked)
            }
          }
          host.say(n, n.interactive && n.agent === 'claude' ? (c.text ?? '') : text, 'You', c.files)
        }
        break
      case 'answer':
        if (n) {
          host.answer(n, text === 'yes')
        }
        break
      case 'reload':
        if (n) {
          if (view.draft && !n.parent) {
            await prepare(c)
          } else {
            host.reload(n)
          }
        }
        break
      case 'optimize':
        if (view.board.nodes.length) {
          await jobs.optimize()
        }
        break
      case 'cancel':
        jobs.stop()
        break
      case 'approve':
        await jobs.approve()
        break
      case 'continue':
      case 'continueAll': {
        const pending = view.board.nodes.filter(
          (x) => x.state === 'Paused' && !x.archived && (c.action === 'continueAll' || x === n)
        )
        if (pending.length) {
          await host.preflight()
          for (const x of pending) {
            if (x.state === 'Paused' && view.board.nodes.includes(x)) {
              if (x.interactive) {
                host.launch(x, '', true)
                x.restored = false
                update()
                continue
              }
              host.say(
                x,
                'Continue the work interrupted when Director closed. Check current progress before repeating any step.'
              )
            }
          }
        }
        return
      }
    }
    update()
  }
  function stop() {
    jobs.stop()
    for (const n of view.board.nodes) {
      host.close(n)
      n.restored = true
    }
  }
  return { view, host, jobs, act, stop }
}
