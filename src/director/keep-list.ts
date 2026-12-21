// Keeps the checklist true from the work itself: the answer of every finished turn is read once,
// and what was asked once it is clear that work has begun. No agent has to remember a command.
// What was read is saved with the agent, so an answer from before a restart is read after it.
import { toRead } from './answer'
import { atWork } from './item-state'
import { apply, plainNews, type Turn } from './read-apply'
import { question, reach, twice } from './read-ask'
import type { Ask } from './read-call'
import type { Chat, View } from './shared'

/** A question that is only answered is over by then, and is read once with its answer. */
export const BEGUN = 20000
const LANES = 3
const AGAIN = [10000, 60000, 300000]
const DAY = 86400000
export const UNREAD = 'Its last answer could not be read for the checklist.'
/** Words of the app are no task: what they bring about is read with the answer. */
const APP = ['Team', 'Timer', 'Director app']

const told = (n: Chat, until = Infinity) =>
  n.messages.findLast(
    (m) => !m.tool && !m.note && !m.speed && m.from !== n.name && (m.at ?? n.start) <= until
  )
const agent = (n: Chat) => !n.helper && !n.observed && !n.removed

type Job = { n: Chat; kind: 'answer' | 'ask'; stamp: number; turn: Turn }
/** What of this agent was not read yet. */
export function due(n: Chat, now: number): Job | undefined {
  if (!agent(n) || n.reading === 'now' || now < (n.read?.next ?? 0)) {
    return
  }
  const r = n.result
  const unread = r && r.at !== n.read?.answer && now - r.at < DAY
  const last = told(n, unread ? r.at : undefined)
  const by = last?.from
  const ask = last && !APP.includes(last.from) ? last.text : ''
  const began = last?.at ?? n.start
  if (unread) {
    const turn = { ask, by, answer: r.text, began: Math.min(began, r.at), at: r.at }
    return { n, kind: 'answer', stamp: r.at, turn }
  }
  if (
    ask &&
    n.depth <= 1 &&
    (n.state === 'Working' || n.question) &&
    !n.archived &&
    began > (r?.at ?? 0) &&
    began !== n.read?.ask &&
    now - began >= BEGUN
  ) {
    return { n, kind: 'ask', stamp: began, turn: { ask, by, answer: '', began, at: began } }
  }
}

/** The one who asked the person works again: it has its answer. */
function answered(view: View, now: number) {
  let changed = false
  for (const c of view.board.areas.flatMap((a) => a.checks)) {
    if (!c.question) {
      continue
    }
    const n = view.board.nodes.find((x) => x.id === c.asker && !x.removed)
    const heard = n && told(n)
    const new_ = !!heard && !APP.includes(heard.from) && (heard.at ?? 0) > (c.updated ?? 0)
    if (!n || (new_ && atWork(view.board, n.id))) {
      Object.assign(c, { question: undefined, asker: undefined, revision: c.revision + 1 })
      if (!c.ready && c.state !== 'done' && n) {
        Object.assign(c, { state: 'doing', assignee: n.id, updated: now })
      }
      changed = true
    }
  }
  return changed
}

/** The person may switch it off: then the agents mark their items themselves. */
export const keeps = (view: Pick<View, 'settings'>) => view.settings?.keepList !== false

export function listKeeper(
  view: View,
  ask: Ask,
  update: () => void,
  record: (line: string) => void = () => {}
) {
  const running = new Set<Job>()
  const done = ({ n, kind, stamp }: Job) => {
    n.read = { ...n.read, [kind]: stamp, tries: undefined, next: undefined }
    n.reading = undefined
    toRead(n)
  }
  /** Two that may both add what the person asked for are read one after the other. */
  const free = (job: Job) =>
    running.size < LANES &&
    ![...running].some((x) => x.n === job.n) &&
    !(job.n.depth <= 1 && [...running].some((x) => x.n.depth === 0)) &&
    !(job.n.depth === 0 && [...running].some((x) => x.n.depth <= 1))

  async function read(job: Job) {
    const { n, turn } = job
    const found = reach(view.board, n, Date.now())
    if (!turn.answer.trim() && job.kind === 'answer') {
      return done(job)
    }
    if (n.depth >= 2 && !found.length) {
      n.loose = undefined
      return done(job)
    }
    running.add(job)
    n.reading = job.kind === 'answer' ? 'now' : undefined
    const from = Date.now()
    const words = question(view.board, n, found, turn)
    const spent = { calls: 0, in: 0, out: 0 }
    const said = await twice(async () => {
      if (!keeps(view) || !agent(n)) {
        return
      }
      const got = await ask(n.agent, n.folder || view.folder, words)
      spent.calls++
      spent.in += got?.spent.in ?? 0
      spent.out += got?.spent.out ?? 0
      return got
    }, turn)
    running.delete(job)
    n.reading = undefined
    record(
      `read ${job.kind}: ${said ? 'ok' : 'nothing'}, ${spent.calls} calls, ${spent.in} in, ${spent.out} out, ${Date.now() - from} ms`
    )
    if (!keeps(view) || !agent(n) || !view.board.nodes.includes(n)) {
      return
    }
    if (said) {
      apply(view.board, n, found, said, turn)
      done(job)
    } else {
      const tries = n.read?.tries ?? 0
      if (!tries && job.kind === 'answer') {
        plainNews(view.board, n, turn)
      }
      if (tries < AGAIN.length) {
        n.read = { ...n.read, tries: tries + 1, next: Date.now() + AGAIN[tries] }
      } else {
        done(job)
        n.loose = n.parent && job.kind === 'answer' ? UNREAD : undefined
      }
    }
    update()
  }

  return {
    tick(now: number) {
      if (!keeps(view)) {
        view.board.nodes.forEach((n) => (n.reading = undefined))
        return
      }
      if (answered(view, now)) {
        update()
      }
      for (const n of view.board.nodes) {
        const job = due(n, now)
        // Until it has been read its item is not shown as left alone.
        if (job?.kind === 'answer' && !n.read?.tries) {
          n.reading = 'waits'
        } else if (!job && n.reading === 'waits') {
          n.reading = undefined
        }
        if (job && free(job)) {
          void read(job)
        }
      }
    },
    busy: () => running.size
  }
}
