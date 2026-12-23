import { readBoardFacts } from './board-index'
import { statusText } from './connectors-data'
import type { Board, Chat } from './shared'
import { shortModel, stoppedEarly } from '../shared/agent-map/layers'

/** Why work on an item is not going on: interrupted, failed, cut off, or waiting for an answer. */
export function itemStopped(n: Chat) {
  const early = stoppedEarly(n)
  if (early) {
    return early
  }
  if (n.state === 'Failed' || n.outgoing?.failed) {
    return `${n.name} failed${n.line ? `: ${n.line}` : ''}`
  }
  if (n.state === 'Connection lost') {
    return `${n.name} lost its connection`
  }
  if (n.state === 'Stopped') {
    return `${n.name} was stopped`
  }
  if (n.state === 'Paused' && n.held) {
    return `${n.name} is paused`
  }
  if (n.state === 'Waiting for you' || n.question) {
    return `${n.name} waits for an answer in its terminal`
  }
}
import {
  areaAtWork,
  atWork,
  checker,
  commandRuns,
  givenTo,
  itemMark,
  itemOwner,
  under,
  waiter
} from './item-state'

function row(n: Chat, item?: string) {
  const queued = n.task?.waits && !n.held
  const stopped = n.closing || n.reloading ? undefined : stoppedEarly(n)
  return {
    bg: n.background,
    ...n,
    item,
    stopped,
    waitsFor: queued ? n.line : n.state === 'Paused' ? n.rest?.words : undefined,
    line: n.reloading ? 'Reloading' : (stopped ?? n.undelivered ?? statusText(n)),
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
        const on = givenTo(board, c).filter((n) => atWork(board, n.id) || commandRuns(board, n))
        const owners = itemMark(board, a, c) === 'doing' ? [itemOwner(board, a, c), ...on] : []
        for (const owner of new Set(owners.flatMap((n) => n ?? []))) {
          doing.set(owner.id, c.text)
          worked.push({ id: c.id, by: owner })
        }
      }
    }
    const visible = {
      ...board,
      areas: board.areas.map((a) => ({
        ...a,
        working: areaAtWork(board, a),
        checks: a.checks.map((c) => {
          const agent = itemOwner(board, a, c) ?? director
          const at = c.completed ?? c.updated ?? c.created ?? 0
          const age = now - at
          return {
            at,
            when: clock(at),
            filed: c.state === 'done' && age >= 7000,
            filing: c.state === 'done' && age >= 6300 && age < 7000,
            fresh: age < 60000,
            mark: itemMark(board, a, c),
            // Finished and not checked yet: who looks at it next.
            waitsIn: waiter(board, c)?.name,
            checker: ['ready', 'confirm'].includes(itemMark(board, a, c))
              ? checker(board, c)?.name
              : undefined,
            // Begun by an agent that ended in the middle of it.
            stopped: [...givenTo(board, c), ...(c.state === 'doing' && agent ? [agent] : [])]
              .map(itemStopped)
              .find(Boolean),
            // Whose item it is while it is worked on: the map lights that agent's row.
            by: itemMark(board, a, c) === 'doing' ? itemOwner(board, a, c)?.id : undefined,
            detail: {
              agent: agent?.name,
              // A manager has its section's name, and an item its own in the card's head: nothing is said twice.
              meta: [...new Set([a.name, agent?.name])].filter(Boolean).join(' · '),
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
                  .join(' · ') || (itemMark(board, a, c) === 'doing' ? agent?.line : ''),
              // News always says when it was said.
              at: c.progress || c.proof ? clock(at) : ''
            },
            ...c
          }
        })
      })),
      nodes: board.nodes
        .filter((n) => !n.archived && !n.removed && (!n.parent || n.kept || n.state !== 'Done'))
        .map((n) => ({
          ...row(n, doing.get(n.id)),
          // A helper lights its own items, a manager also those of its helpers. The Director only its own.
          lights: worked
            .filter((w) => (n === director ? w.by === n : under(board, w.by, n.id)))
            .map((w) => w.id)
        })),
      finished: []
    }
    return visible
  })
}
