import { item as teamItem, linkedItems } from './team-item'
import { finishStatus } from './manager-finish'
import { boardIndex, readBoardFacts } from './board-index'
import { waitsFor } from './waits-for'
import { asksOnly } from './wait-for'
import { statusText } from './connectors-data'
import { lineIsOld, namesNow } from './row-facts'
import type { MapArea, MapCheck } from '../shared/agent-map/types'
import type { Board, Chat } from './shared'
import { shortModel, stepWords, stoppedEarly } from '../shared/agent-map/layers'
import { groupScripts } from '../shared/agent-map/scripts'
import { areaName, called } from '../shared/agent-map/names'

const shownName = (n?: Chat) => n && called(n)

/** Why work on an item is not going on: interrupted, failed, cut off, or waiting for an answer. */
export function itemStopped(n: Chat) {
  const early = stoppedEarly(n)
  if (early) {
    return early
  }
  if (n.state === 'Failed' || n.outgoing?.failed) {
    return `${called(n)} failed${n.line ? `: ${n.line}` : ''}`
  }
  if (n.state === 'Connection lost') {
    return `${called(n)} lost its connection`
  }
  if (n.state === 'Stopped') {
    return `${called(n)} was stopped`
  }
  if (n.state === 'Paused' && n.held) {
    return `${called(n)} is paused`
  }
  if (n.state === 'Waiting for you' || n.question) {
    return `${called(n)} waits for an answer in its terminal`
  }
}
import {
  areaAtWork,
  checker,
  givenTo,
  itemMark,
  itemOwner,
  isCommand,
  isHelper,
  under,
  waiter,
  workersOf
} from './item-state'

/** Who is on it now, and since when its line was not renewed. */
function rowFacts(board: Board, a: MapArea, c: MapCheck) {
  const now = namesNow(board, a, c)
  const more = now.length > 3 ? ` and ${now.length - 3} more` : ''
  const old = lineIsOld(c) ? (c.said ?? c.marked) : undefined
  return c.state === 'done' || (!now.length && !old)
    ? undefined
    : { now: now.slice(0, 3).join(', ') + more, old }
}
function row(board: Board, n: Chat, item?: string) {
  const waits = waitsFor(board, n)
  const queued = n.task?.waits && !n.held
  const stopped = n.closing || n.reloading ? undefined : stoppedEarly(n)
  const unfinished = finishStatus(board, n)
  const unanswered = n.checklistInbox?.pending.length ? unfinished : undefined
  const line =
    n.startWait ?? n.reloading ?? stopped ?? unfinished ?? stepWords(n)?.line ?? statusText(n)
  return {
    bg: n.background,
    ...n,
    item,
    stopped,
    waitsFor: n.keeper?.state === 'waiting' ? waits?.why : (unanswered ?? waits?.why ?? unfinished),
    waits:
      n.keeper?.state === 'waiting'
        ? waits?.short
        : (unanswered ?? waits?.short ?? (unfinished && 'Unfinished tasks')),
    line: n.keeper?.state === 'running' && !n.keeper.checked ? `${line} · not checked` : line,
    state:
      n.closing || n.reloading
        ? 'Working'
        : queued
          ? 'Waiting'
          : n.kept && n.state === 'Done'
            ? 'Idle'
            : n.state,
    agent: n.helper === 'Speed' ? 'local' : n.helper === 'Process' ? 'task' : n.agent,
    // The model the program itself reported wins over the one it was launched with.
    model: n.helper === 'Speed' ? '' : shortModel(n.reported?.model || n.model),
    worked: n.worked ?? 0
  }
}
const onMap = (n: Chat) => !n.archived && !n.removed && (!n.parent || n.kept || n.state !== 'Done')

/** A window-only index built when the board changes, independent of the map's clock. */
export function boardScripts(board: Board) {
  const agents = board.nodes.filter((n) => onMap(n) && !isCommand(n) && !n.closing && !n.retired)
  const scripts = board.nodes.filter(
    (n) => isCommand(n) && n.state === 'Working' && !n.archived && !n.retired && !n.closing
  )
  return groupScripts(agents, scripts, board.nodes)
}

/** The words an item gets when its agent said nothing more than that it is finished: the mark says it. */
const PLAIN = /^(?:Finished|Built)(?:, waiting for a check)?$/
export function mapBoard(board: Board, now: number) {
  return readBoardFacts(board, () => {
    const formatter = new Intl.DateTimeFormat(undefined, { hour: '2-digit', minute: '2-digit' })
    const clock = (at: number) => (at ? formatter.format(new Date(at)) : '')
    const director = board.nodes[0]
    const doing = new Map<string, string>()
    const worked: { id: string; by: Chat }[] = []
    for (const a of board.areas) {
      for (const c of a.checks) {
        for (const owner of workersOf(board, a, c)) {
          doing.set(owner.id, c.text)
          worked.push({ id: c.id, by: owner })
        }
      }
    }
    const visible = {
      ...board,
      areas: board.areas.map((a) => ({
        ...a,
        name: areaName(a, board.nodes),
        working: areaAtWork(board, a),
        checks: a.checks.map((c) => {
          const agent = itemOwner(board, a, c) ?? director
          const linked = (c.given ?? [])
            .map((id) => boardIndex(board).byId.get(id))
            .filter((n) => n && !n.removed)
            .map(shownName)
          const at = c.completed ?? c.updated ?? c.created ?? 0
          const age = now - at
          return {
            at,
            when: clock(at),
            filed: c.state === 'done' && age >= 7000,
            filing: c.state === 'done' && age >= 6300 && age < 7000,
            fresh: age < 60000,
            mark: itemMark(board, a, c),
            facts: rowFacts(board, a, c),
            // Finished and not checked yet: who looks at it next.
            waitsIn: shownName(waiter(board, c)),
            asksOnly: asksOnly(board, c) || undefined,
            checker: ['ready', 'confirm'].includes(itemMark(board, a, c))
              ? shownName(checker(board, c))
              : undefined,
            // Begun by an agent that ended in the middle of it.
            stopped: [...givenTo(board, c), ...(c.state === 'doing' && agent ? [agent] : [])]
              .map(itemStopped)
              .find(Boolean),
            // Whose item it is while it is worked on: the map lights that agent's row.
            by: workersOf(board, a, c)[0]?.id,
            detail: {
              agent: shownName(agent),
              // A manager has its section's name, and an item its own in the card's head: nothing is said twice.
              meta: [
                ...new Set([areaName(a, board.nodes), shownName(agent)]),
                ...(c.requests ?? []).map(
                  ({ from, at }) => `From ${from} at ${new Date(at).toLocaleString()}`
                )
              ]
                .filter(Boolean)
                .join(' · '),
              linked: linked.filter(Boolean).join(', ') || undefined,
              what: c.why && c.why !== c.text ? c.why : '',
              done: c.doneWhen && c.doneWhen !== c.text ? c.doneWhen : '',
              now:
                [
                  c.state === 'done' && c.proof
                    ? ''
                    : c.ready && PLAIN.test(c.progress ?? '')
                      ? ''
                      : c.progress,
                  c.files,
                  c.proof ?? (c.ready && c.checked ? `Checked: “${c.checked}”` : '')
                ]
                  .filter(Boolean)
                  .join(' · ') ||
                (workersOf(board, a, c)[0]?.line ?? ''),
              // News always says when it was said.
              at: c.progress || c.proof ? clock(at) : ''
            },
            ...c
          }
        })
      })),
      nodes: board.nodes.filter(onMap).map((n) => {
        const current = doing.get(n.id) ?? (isHelper(n) ? teamItem(board, n) : undefined)
        const linked = linkedItems(board, n).filter((c) => c.text !== current)
        return {
          ...row(board, n, current),
          linkedItems: linked.length ? linked : undefined,
          // A helper lights its own items, a manager also those of its helpers. The Director only its own.
          lights: worked
            .filter((w) => (n === director ? w.by === n : under(board, w.by, n.id)))
            .map((w) => w.id)
        }
      }),
      finished: []
    }
    return visible
  })
}
