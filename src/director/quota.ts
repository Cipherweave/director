import { join } from 'node:path'
import { writeLatest } from './file-writer'
import { readdirSync, readFileSync } from 'node:fs'
import { root, guestHome, terminalHome } from './runtime'
import { quotaReader } from './limits'
import { claudeBrings, claudeSeenAt, doubtClaude, snapshot, restoreLimits } from './usage'
import { recorder } from './signals'
import { claudePace } from '../main/memory/map-limits'
import { teamOf } from './preferences'
import type { Program, View } from './shared'
import type { provider } from './provider'

/**
 * Each check of Claude's limits reads gigabytes of saved chats: often enough to fill the computer's
 * memory and to keep its drive busy. The status lines of running agents bring the same numbers for
 * nothing. So while a Claude agent is open and has brought some, the app does not check by itself:
 * only at the person's Refresh, after a limit message, and when a window has started again.
 */
const HOUR = 60 * 60000
const note = recorder('limits')
/** A window's new numbers did not come yet, or checks keep failing. */
const NEAR = 5 * 60000
/** How long to wait after a check of Claude made at `last`. A window that started again since: no wait. */
function claudeWait(last: number, now: number, keep: number) {
  const known = snapshot('claude')
  const windows = [known?.session, known?.weekly, ...(known?.buckets ?? [])].filter((w) => !!w)
  const over = windows.filter((w) => w.resetsAt != null && w.resetsAt <= now)
  if (over.some((w) => w.resetsAt! > last)) {
    return 0
  }
  const least = Math.min(100, ...windows.map((w) => 100 - w.usedPercent))
  const pace = Math.min(over.length ? NEAR : Infinity, claudePace(least, keep) * 60000)
  const renewals = windows.flatMap((w) =>
    w.resetsAt != null && w.resetsAt > now ? w.resetsAt : []
  )
  return Math.min(pace, ...renewals.map((at) => at + 1000 - last))
}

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
  /** An agent was told its limit is reached: the numbers here are too old, however young. */
  const hits = new Set<string>()
  const started = Date.now()
  /** A running Claude agent brings the numbers, or is about to: right after a start all of them open. */
  function brings(data: NonNullable<Cache['data']>, now: number) {
    const mine = view.board.nodes.filter((n) => n.agent === 'claude' && n.interactive)
    return claudeBrings()
      ? mine.some((n) => clients.has(n.id))
      : mine.some((n) => n.conversation && !n.archived) &&
          now - started < 2 * NEAR &&
          now - (data.updatedAt ?? 0) < HOUR
  }
  function request(agent: Program, force = false) {
    const wait = (last: number, now: number) =>
      agent === 'claude'
        ? claudeWait(last, now, teamOf(view.settings).keep)
        : (view.settings?.minutes ?? 5) * 60000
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
    const cooldown = wait(last ?? 0, now)
    const seen = now - claudeSeenAt(force)
    // Every number is younger than a minute: no program is started for them. For the person's own
    // Refresh that means every one, also a model's own. A limit an agent has hit is looked at a
    // minute after the last check, whatever the agents bring.
    const fresh = hits.has(mode + agent) ? now - (last ?? 0) : seen
    const again = now >= (retry[mode + agent] ?? Infinity)
    if (agent === 'claude' && !again && seen >= 0 && fresh >= 0 && fresh < 60000) {
      later(now + 60000 - fresh)
      return Promise.resolve(true)
    }
    const asks = force || hits.has(mode + agent) || again || cooldown <= 0
    if (agent === 'claude' && !asks && entry.data && !entry.error && brings(entry.data, now)) {
      later(now + NEAR)
      status.error = undefined
      return Promise.resolve(true)
    }
    // After a restart, or at the person's own Refresh, the saved wait does not count.
    const first = !asked.has(mode + agent)
    asked.add(mode + agent)
    if (
      !force &&
      !hits.has(mode + agent) &&
      !again &&
      !(first && (entry.error || now - (entry.data?.updatedAt ?? 0) > 60000)) &&
      last != null &&
      now >= last &&
      now - last < cooldown
    ) {
      // A status line may bring the plan near its end meanwhile: looked at again before that.
      later(Math.min(last + cooldown, now + NEAR))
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
    hits.delete(mode + agent)
    status.next = now + wait(now, now)
    status.busy = true
    status.error = undefined
    persist()
    publish()
    const selected = mode
    if (agent === 'claude') {
      note(`check of Claude began${force ? ', asked by Refresh' : ''}`)
    }
    const job = read(agent, folder)
      .then((ok) => {
        if (!ok) {
          throw new Error('No windows')
        }
        entry.data = snapshot(agent)
        entry.error = undefined
        status.failed = undefined
        // One quick try again when a later one fails.
        soon[selected + agent] = 2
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
        // Claude's check is a heavy one, and a failed one no less: after three tries it waits longer.
        const pause = message.startsWith('Sign in') || agent !== 'claude' ? 60000 : NEAR
        const wait = tries <= 3 && !message.startsWith('Sign in') ? 10000 : pause
        // Its own moment: how long the normal wait is may change until then.
        retry[selected + agent] = Date.now() + wait
        later(Date.now() + wait)
        status.next = Date.now() + wait
        return false
      })
      .finally(() => {
        active.delete(agent)
        if (agent === 'claude') {
          const how = entry.error || status.failed ? 'without an answer' : 'with an answer'
          note(`check of Claude ended after ${Math.round((Date.now() - now) / 1000)} s ${how}`)
        }
        status.busy = false
        // The wait counts from the answer: a slow computer is not asked without a pause.
        entry.at = Date.now()
        later(
          entry.at + (hits.has(selected + agent) ? 60000 : Math.min(NEAR, wait(entry.at, entry.at)))
        )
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
    /** The program said the limit is reached: asked now, or as soon as the last answer is a minute old. */
    reached(agent: Program) {
      const now = Date.now()
      const known = snapshot('claude')?.buckets?.some(
        (b) => b.usedPercent >= 100 && (b.resetsAt ?? 0) > now
      )
      // Shown as used up already: every further message would only start the same heavy check.
      if (agent === 'claude' && !known) {
        hits.add(mode + agent)
        doubtClaude()
        void request(agent)
      }
    },
    stop() {
      clearTimeout(timer)
    }
  }
}
