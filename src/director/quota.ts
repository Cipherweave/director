import { join } from 'node:path'
import { readdirSync, readFileSync, writeFileSync, renameSync } from 'node:fs'
import { root, guestHome, terminalHome } from './runtime'
import { quotaReader } from './limits'
import { snapshot, restoreLimits } from './usage'
import type { Program, View } from './shared'
import type { provider } from './provider'

type Cache = { folder?: string; at?: number; error?: string; data?: ReturnType<typeof snapshot> }

function previousFolder(ubuntu: boolean) {
  let newest = 0
  let folder: string | undefined
  for (const name of readdirSync(root)) {
    if (!/^run-[a-f0-9-]{36}\.json$/i.test(name)) {
      continue
    }
    try {
      const run: View = JSON.parse(readFileSync(join(root, name), 'utf8'))
      if (!run.folder || !!run.wsl !== ubuntu) {
        continue
      }
      for (const n of run.board.nodes) {
        const at = n.end ?? n.start
        if (n.agent === 'claude' && n.completedTurn && at > newest) {
          newest = at
          folder = n.folder || run.folder
        }
      }
    } catch {
      continue
    }
  }
  return folder
}
export function automaticLimits(
  view: View,
  clients: Map<string, ReturnType<typeof provider>>,
  publish: () => void
) {
  const path = join(root, 'limits.json')
  let saved: Record<string, Cache> = {}
  try {
    saved = JSON.parse(readFileSync(path, 'utf8')) ?? {}
  } catch {
    /* First launch */
  }
  const persist = () => {
    try {
      writeFileSync(`${path}.next`, JSON.stringify(saved), { mode: 0o600 })
      renameSync(`${path}.next`, path)
    } catch {
      /* Keep the in-memory cooldown if the disk is full. */
    }
  }
  const read = (agent: Program, folder: string) => quotaReader(view, clients)(agent, folder)
  const active = new Map<Program, Promise<boolean>>()
  let mode = ''
  let timer: ReturnType<typeof setTimeout> | undefined
  let due = Infinity
  function later(at: number) {
    if (at >= due) {
      return
    }
    clearTimeout(timer)
    due = at
    timer = setTimeout(
      () => {
        due = Infinity
        refresh()
      },
      Math.max(1, at - Date.now())
    )
  }
  function request(agent: Program) {
    const cooldown = (view.settings?.minutes ?? 5) * 60000
    const pending = active.get(agent)
    if (pending) {
      return pending
    }
    if (!view.folder || !view.available.includes(agent)) {
      return Promise.resolve(false)
    }
    const entry = (saved[mode + agent] ??= {})
    const status = ((view.quotas ??= {})[agent] ??= {})
    const last = entry.at
    const now = Date.now()
    if (last != null && now >= last && now - last < cooldown) {
      later(last + cooldown)
      status.error = entry.error
      status.next = last + cooldown
      return Promise.resolve(!!entry.data && !entry.error)
    }
    const folder =
      agent === 'claude' ? entry.folder : view.folder || (view.wsl ? guestHome() : terminalHome)
    if (!folder) {
      status.error = 'Waiting for a Claude session.'
      return Promise.resolve(false)
    }
    entry.at = now
    later(now + cooldown)
    status.next = now + cooldown
    status.busy = true
    status.error = undefined
    persist()
    publish()
    const selected = mode
    const job = read(agent, folder)
      .then((ok) => {
        if (!ok) {
          throw new Error('No windows')
        }
        entry.data = snapshot(agent)
        entry.error = undefined
        return true
      })
      .catch((err: unknown) => {
        const message = err instanceof Error ? err.message : ''
        entry.error =
          agent === 'codex'
            ? 'Run codex to sign in and check your limits.'
            : /^(Claude |Open Claude )/.test(message)
              ? message
              : 'Open Claude in your folder to check your sign in.'
        if (agent === 'claude' && /trust/.test(entry.error) && entry.folder === folder) {
          entry.folder = undefined
        }
        return false
      })
      .finally(() => {
        active.delete(agent)
        status.busy = false
        status.error = entry.error
        persist()
        if (selected !== mode) {
          restoreLimits(agent, saved[mode + agent]?.data)
          refresh()
        }
        publish()
      })
    active.set(agent, job)
    return job
  }
  function refresh(next = view, pool = clients, trusted?: string) {
    view = next
    clients = pool
    const key = view.wsl ? 'ubuntu.' : 'local.'
    if (mode !== key) {
      mode = key
      view.quotas = {}
      if (
        view.available.includes('claude') &&
        !view.board.nodes.some((n) => n.agent === 'claude' && n.completedTurn)
      ) {
        const archive = (saved[`${key}claude`] ??= {})
        if (!view.settings?.realTerminal) {
          archive.folder ??= previousFolder(!!view.wsl)
        }
      }
      for (const a of ['codex', 'claude'] as const) {
        restoreLimits(a, saved[key + a]?.data)
      }
    }
    const session = view.board.nodes.find(
      (n) => n.agent === 'claude' && n.interactive && n.conversation && clients.has(n.id)
    )
    const folder = trusted || session?.folder || view.folder
    if (
      folder &&
      (trusted || session || view.board.nodes.some((n) => n.agent === 'claude' && n.completedTurn))
    ) {
      const cache = (saved[`${key}claude`] ??= {})
      if (cache.folder !== folder) {
        cache.folder = folder
        cache.error = undefined
        persist()
      }
    }
    for (const a of view.available) {
      if (
        a === 'claude' &&
        view.settings?.realTerminal &&
        !trusted &&
        !session &&
        !view.board.nodes.some((n) => n.agent === 'claude' && n.completedTurn)
      ) {
        continue
      }
      void request(a)
    }
    publish()
  }

  return {
    status: () => view.quotas,
    request,
    refresh,
    stop() {
      clearTimeout(timer)
    }
  }
}
