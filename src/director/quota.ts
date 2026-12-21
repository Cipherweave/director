import { join } from 'node:path'
import { writeLatest } from './file-writer'
import { readdirSync, readFileSync } from 'node:fs'
import { root, guestHome, terminalHome } from './runtime'
import { quotaReader } from './limits'
import { claudeSeenAt, snapshot, restoreLimits, statusFedAt } from './usage'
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
    void writeLatest(path, JSON.stringify(saved)).catch(() => {})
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
  const asked = new Set<string>()
  // Right after a start every agent opens at once and a reading may not come through: soon again.
  const soon: Record<string, number> = {}
  const retry: Record<string, number> = {}
  function request(agent: Program, force = false) {
    // Claude answers `/usage` for free, so it is asked more often than the setting says: every
    // minute while it works and its status line brings no numbers of its own.
    const fed = Date.now() - statusFedAt() < 60000
    const busy = view.board.nodes.some((n) => n.agent === 'claude' && n.state === 'Working')
    const cooldown =
      (agent === 'claude' ? (busy && !fed ? 1 : 3) : (view.settings?.minutes ?? 5)) * 60000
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
    const seen = now - claudeSeenAt()
    if (agent === 'claude' && seen >= 0 && seen < 60000) {
      // Every number is younger than a minute: no program is started for them.
      later(now + 60000 - seen)
      return Promise.resolve(true)
    }
    // After a restart, or at the person's own Refresh, the saved wait does not count.
    const first = !asked.has(mode + agent)
    asked.add(mode + agent)
    if (
      !force &&
      !(now >= (retry[mode + agent] ?? Infinity)) &&
      !(first && (entry.error || now - (entry.data?.updatedAt ?? 0) > 60000)) &&
      last != null &&
      now >= last &&
      now - last < cooldown
    ) {
      later(last + cooldown)
      status.error = entry.error
      status.next = last + cooldown
      return Promise.resolve(!!entry.data && !entry.error)
    }
    const folder =
      agent === 'claude'
        ? entry.folder || view.folder
        : view.folder || (view.wsl ? guestHome() : terminalHome)
    if (!folder) {
      status.error = 'Waiting for a Claude session.'
      return Promise.resolve(false)
    }
    entry.at = now
    delete retry[mode + agent]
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
        status.failed = undefined
        soon[selected + agent] = 3
        return true
      })
      .catch((err: unknown) => {
        const message = err instanceof Error ? err.message : ''
        // A failed read keeps the last numbers; only a signed out program asks for something.
        entry.error =
          agent === 'codex'
            ? entry.data
              ? undefined
              : 'Run codex to sign in and check your limits.'
            : message.startsWith('Sign in')
              ? message
              : entry.data
                ? undefined
                : 'Waiting for the first reading.'
        status.failed = !!entry.data && !entry.error
        const tries = (soon[selected + agent] = (soon[selected + agent] ?? 0) + 1)
        const wait = tries <= 3 && !message.startsWith('Sign in') ? 10000 : 60000
        // Its own moment: how long the normal wait is may change until then.
        retry[selected + agent] = Date.now() + wait
        later(Date.now() + wait)
        status.next = Date.now() + wait
        return false
      })
      .finally(() => {
        active.delete(agent)
        status.busy = false
        // The wait counts from the answer: a slow computer is not asked without a pause.
        entry.at = Date.now()
        later(entry.at + cooldown)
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
        // Asked once, by the person's own Refresh: then it goes on, or "trying again" is not true.
        !asked.has(mode + a) &&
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
