// What an agent waits for, in plain words: a row on the map must not look like work while its agent
// only waits. `short` stands on the row, `why` is the whole reason, for the hint and the chat.
import { boardIndex, boardNow, readBoardFacts } from './board-index'
import { atWork, isCommand, itemOwner } from './item-state'
import { called, taskWord } from '../shared/agent-map/names'
import { asksOnly, waitFor, waitsUntil } from './wait-for'
import { waitingForCheck, waitingText } from '../shared/agent-map/keeper'
import { againText } from './reload-wait'
import type { Board, Chat } from './shared'

export type Waits = { short: string; why: string }

/** A command that began just now is a step like any other. */
const LONG = 10000
const NAME = 16
const who = (name: string, others = 'another agent') => (name.length <= NAME ? name : others)

/** Never only "Waiting": the row says what for, in the width it has. */
const ITS_COMMAND = 'Waits for its command'
const cut = (text: string) => (text.length <= 20 ? text : `${text.slice(0, 19).trim()}…`)

const clock = (at: number) =>
  new Date(at).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })

/** A heavy command that does not fit into the free memory yet. */
const memory = ({ name, since, wait }: NonNullable<Chat['step']>) => ({
  short: 'Waits for memory',
  why: wait
    ? `${name}. ${wait}`
    : `Waits for free memory: ${name}${since ? `, since ${clock(since)}` : ''}`
})

/** A start that has no room yet. */
function start(n: Chat): Waits {
  const short = /\bmemory\b/i.test(n.line)
  return { short: short ? 'Waits for memory' : 'Waits for its turn', why: n.line }
}

/** The rows it is on, when every one of them waits: with one it can go on with, it does not wait. */
function row(board: Board, n: Chat): Waits | undefined {
  const index = boardIndex(board)
  // Once a drawing for all agents, not all rows again for each of them.
  if (!index.doing) {
    index.doing = new Map()
    for (const a of board.areas) {
      for (const c of a.checks) {
        const owner = c.state === 'doing' && !c.ready && itemOwner(board, a, c)
        if (owner) {
          index.doing.set(owner, [...(index.doing.get(owner) ?? []), c])
        }
      }
    }
  }
  const mine = index.doing.get(n) ?? []
  const c = mine.length && mine.every((x) => x.waits) ? mine[0] : undefined
  if (!c?.waits) {
    return
  }
  const kind = waitFor(board, c.waits)
  const head = /^([^:]{1,48}):/.exec(c.waits)?.[1].trim()
  const called = head?.toLowerCase()
  const agent = called === 'director' || index.active.some((x) => x.name.toLowerCase() === called)
  const asks = asksOnly(board, c)
  const short =
    kind === 'person'
      ? asks
        ? 'Asks you'
        : 'Waits for you'
      : head && (agent || kind === 'agent')
        ? `${asks ? 'Asks' : 'Waits for'} ${who(head)}`
        : kind === 'program'
          ? ITS_COMMAND
          : kind === 'time'
            ? `Waits until ${clock(waitsUntil(c.waits, boardNow(board))!)}`
            : `Waits: ${cut(c.waits)}`
  return { short, why: `${asks ? 'Asks' : 'Waits'}: ${c.waits}` }
}

/** Commands of its own that go on: only a wait among them says what for, a test says itself. */
function command(list: Chat[]): Waits | undefined {
  const first = list.find((c) => taskWord(c) !== 'Waiting') ?? list[0]
  if (!first) {
    return
  }
  const short =
    {
      Testing: 'Waits for its test',
      Building: 'Waits for its build'
    }[taskWord(first)] ?? ITS_COMMAND
  return { short, why: `Waits for its own command: ${first.name}` }
}

/** The command its turn sits in, when that is one that may only wait. The map is drawn in the window,
 *  which has the messages of the open agent only: for the others this goes along (window-view.ts). */
export function waitStep(n: Chat): Chat['waitStep'] {
  if (n.state !== 'Working') {
    return
  }
  // Several run beside each other: with one that is no wait, it works.
  const open = []
  for (let i = n.messages.length - 1; i >= 0 && n.messages[i].tool; i--) {
    if (n.messages[i].result === 'running') {
      open.push(n.messages[i])
    }
  }
  const kinds = open.map(waitOf)
  return kinds.every(Boolean) ? kinds.at(-1) : undefined
}
function waitOf(step: Chat['messages'][number]): Chat['waitStep'] {
  const command = step.command ?? ''
  // Its command alone: a title may well say "once" or "when".
  const waits = taskWord({ name: '', command }) === 'Waiting'
  return waits ? { text: step.text, at: step.at, waits } : undefined
}

/** What this agent waits for now, if it waits. The Director above all others only talks. */
export function waitsFor(board: Board, n: Chat): Waits | undefined {
  if (n.keeper?.state === 'waiting') {
    return {
      short: waitingForCheck(n.keeper.note)
        ? 'Waits for memory check'
        : n.keeper.short
          ? 'Waits for memory'
          : 'Waits for its turn',
      why: waitingText(n.keeper)
    }
  }
  const again = !n.reloading && againText(n)
  if (again) {
    return { short: 'Waits to reload', why: again }
  }
  return readBoardFacts(board, () => {
    if (!n.parent || n.helper || n.question || n.held || n.closing || n.reloading || n.trouble) {
      return
    }
    if (n.task?.waits) {
      return start(n)
    }
    const own = (boardIndex(board).liveChildren.get(n.id) ?? []).filter((c) => !c.retired)
    const commands = own.filter((c) => isCommand(c) && c.state === 'Working')
    if (n.state === 'Working') {
      // Its turn is open, but all it does is sit in a command that waits.
      if (n.step?.waiting) {
        return memory(n.step)
      }
      const step = waitStep(n) ?? n.waitStep
      const now = boardNow(board)
      if (!step || now - (step.at ?? now) < LONG) {
        return
      }
      return step.waits
        ? { short: ITS_COMMAND, why: `Waits in a command: ${step.text}` }
        : undefined
    }
    if (n.state !== 'Idle' || n.outgoing) {
      return
    }
    if (n.step) {
      return n.step.waiting ? memory(n.step) : undefined
    }
    const helpers = own.filter((c) => !isCommand(c) && atWork(board, c.id))
    if (helpers.length) {
      const names = helpers.map((c) => called(c))
      return {
        short: helpers.length > 1 ? 'Waits for helpers' : `Waits for ${who(names[0], 'a helper')}`,
        why: `Waits for ${names.join(', ')}`
      }
    }
    return command(commands) ?? row(board, n)
  })
}

/** These agents as a list shows them that draws the board itself, not the map's rows. */
export function withWaits(board: Board, list: Chat[]): Chat[] {
  return readBoardFacts(board, () =>
    list.map((n) => {
      const waits = waitsFor(board, n)
      return waits ? { ...n, waits: waits.short, waitsFor: waits.why } : n
    })
  )
}
