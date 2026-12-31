import { checklistDraft } from './checklist-transcript'
import { told } from './fact-line'
import { typable } from './terminal-dialog'
import { observeHealth } from './health'
import { step } from './activity'
import { turnAnswer } from './answer'
import { add, tell, type View, type Chat } from './shared'
import type { Event } from './provider'
import { handedIn, isHelper, reopen } from './task'
import { endGrown, grow, settleGrown } from './growing'
import { unpasted } from './readback'
import { isTyped } from './unread'

export const SLOW = 'Slow to open'
export function settle(n: Chat, failed: boolean, id?: string) {
  for (const m of n.messages) {
    if (m.result === 'running' && (!id || m.toolId === id)) {
      m.result = failed ? 'failed' : 'done'
      m.ended = Date.now()
    }
  }
  n.writing = false
}
/** What the map says about a message that was typed and did not go in. */
const UNSENT = 'Typed but not sent: open Terminal'
export function reflect(view: View, n: Chat, e: Event) {
  if (e.user != null) {
    const draft = n.outgoing
    const sent =
      draft &&
      (n.agent === 'codex'
        ? // A tab, a line end of Windows or a space around it is not typed (program-screen.ts).
          [draft.words ?? draft.text].some((w) => e.user === w || e.user === typable(w.trim()))
        : !e.own && isTyped(e.user, draft))
    const text = sent ? draft.text : n.agent === 'claude' ? unpasted(e.user) : e.user
    if (n.kept) {
      reopen(n)
    }
    add(n, text, sent ? draft.from : 'You')
    if (sent) {
      checklistDraft(n, view.board.nodes[0], n.conversation, e.user)
      told(n, draft)
    }
    if (draft && n.agent === 'codex' && !sent) {
      tell(n, 'The program received different text. Check Terminal before continuing.')
    }
    if (sent && draft.files?.length) {
      n.messages.at(-1)!.files = draft.files
    }
    if (sent && n.interactive && n.agent === 'claude') {
      // Claude has it, but may not have read it yet: our copy stays until it did (unread.ts).
      const took = { ...draft, prompt: e.user, early: e.early, at: Date.now() }
      n.unread = [...(n.unread ?? []).slice(-49), took]
    }
    n.outgoing = sent || n.agent === 'codex' ? undefined : draft
    // The message went in: whatever said it was not sent or still sending is wrong now.
    if (!n.outgoing && (n.line === UNSENT || n.line === 'Sending…')) {
      n.state = 'Working'
      n.line = 'Working'
    }
    n.first = undefined
    n.trouble = undefined
    n.notes = undefined
    n.computer = undefined
    if (!n.parent) {
      view.draft = false
    }
  }
  if (e.covered !== undefined) {
    n.covered = e.covered || undefined
  }
  if (n.outgoing && (e.local || e.lost)) {
    const { text, from, files, words, fact } = n.outgoing
    if (e.lost === 'once') {
      // Nothing is lost: it waits again, before every later message.
      n.queued = [{ text, from, files, words, at: Date.now(), fact }, ...(n.queued ?? [])]
    } else {
      add(n, text, from)
      told(n, n.outgoing)
      if (files?.length) {
        n.messages.at(-1)!.files = files
      }
      if (e.lost) {
        tell(n, 'This message may not have arrived. Send it again if it does not answer.')
      }
    }
    n.outgoing = undefined
  }
  // Nothing waits to be sent while the turn is at work: a late "not sent" is only stale.
  if (!e.screenState || (e.screenState === 'unsent' && !n.outgoing && n.state === 'Working')) {
    return
  }
  n.ready = e.screenState === 'ready'
  n.question = e.screenState === 'waiting'
  if (n.ready || e.screenState === 'idle') {
    endGrown(n)
    n.writing = false
  }
  if (n.ready || n.question || ['busy', 'missing'].includes(e.screenState)) {
    n.coming = undefined
  }
  if (e.screenState === 'timeout' && n.coming) {
    n.state = 'Starting'
    n.line = SLOW
  } else if (e.screenState === 'timeout') {
    n.state = 'Connection lost'
    n.line = n.terminalIssue?.reason ?? 'No terminal output after 10 seconds'
  } else if (n.mapUnavailable && e.screenState !== 'waiting') {
    n.state = 'Idle'
    n.line = 'Update Claude Code to see the map'
  } else if (e.screenState === 'opening' || (e.screenState === 'idle' && n.state === 'Starting')) {
    n.state = 'Starting'
    n.line = 'Waiting for the prompt'
  } else if (e.screenState === 'sending' || e.screenState === 'unsent') {
    const failed = e.screenState === 'unsent'
    if (n.outgoing) {
      n.outgoing.failed = failed
    }
    if (n.state !== 'Working') {
      n.state = 'Waiting'
      n.line = failed ? UNSENT : 'Sending…'
    }
  } else if (n.question) {
    n.state = 'Waiting for you'
    n.line = e.asks ?? 'Waiting for you in Terminal'
  } else if (e.screenState === 'missing' || e.screenState === 'blocked') {
    n.state = 'Idle'
    n.line = e.screenState === 'missing' ? 'No recent signal' : 'Check Terminal to send the task'
  } else if (n.ready || e.screenState === 'idle') {
    n.state = isHelper(n) && n.completedTurn && handedIn(n) ? 'Done' : 'Idle'
    n.line = n.ready ? 'Ready' : 'Check Terminal'
  } else {
    n.state = 'Working'
    n.line = 'Working'
    if (!n.parent) {
      view.draft = false
    }
  }
}
export function output(n: Chat, e: Event) {
  if (e.connectors) {
    n.connectors = e.connectors
  }
  if (e.grow) {
    if (grow(n, e.delta!, e.grow)) {
      n.writing = true
      n.line = 'Writing a reply'
    }
    return
  }
  const last = n.messages.at(-1)
  if (e.delta || (e.say && !settleGrown(n, e.say, e.beforeTool))) {
    const pending = last?.partial && !last.grow ? last : undefined
    const index = e.beforeTool ? n.messages.findLastIndex((m) => m.toolId === e.beforeTool) : -1
    if (index >= 0 && e.say) {
      n.messages.splice(index, 0, { at: n.messages[index].at, from: n.name, text: e.say })
    } else if (pending) {
      pending.text = e.say ?? pending.text + (e.delta ?? '')
      pending.partial = !e.say
    } else {
      n.messages.push({ at: Date.now(), from: n.name, text: e.say ?? e.delta!, partial: !e.say })
    }
    // A sentence between steps is written: what follows is thought, not more writing.
    if (e.delta) {
      n.writing = true
      n.line = 'Writing a reply'
    }
  }
  if (e.note) {
    if (last) {
      last.partial = false
    }
    n.writing = false
    if (e.command) {
      n.messages.push({
        at: Date.now(),
        from: n.name,
        text: e.note,
        tool: true,
        toolId: e.toolId,
        result: 'running',
        command: e.command,
        doing: e.doing
      })
    }
    n.steps = [...(n.steps ?? []).slice(-99), e.note]
  }
  if (e.finished) {
    const done = n.messages.findLast((m) => m.toolId === e.finished && m.result === 'running')
    if (done && e.output) {
      done.output = e.output
    }
    settle(n, !!e.failed, e.finished)
  }
  if (e.note || e.finished) {
    const active = n.messages.filter((m) => m.result === 'running')
    const reads = active.filter((m) => m.text.startsWith('Read '))
    n.line =
      reads.length > 1 && reads.length === active.length
        ? `Read ${reads.length} files`
        : step(active.at(-1)?.text ?? e.note ?? 'Thinking')
  }
  if (e.done || e.failure) {
    endGrown(n)
    settle(n, !!e.failure)
    if (last) {
      last.partial = false
    }
    if (e.done) {
      n.line = step(n.messages.findLast((m) => m.from === n.name && !m.tool)?.text ?? 'Ready')
    }
  }
  turnAnswer(n, e)
}

export function properties(n: Chat, e: Event) {
  observeHealth(n, e)
  if (e.model && !e.model.startsWith('<')) {
    n.model = e.model
  }
  if (e.reported) {
    n.reported = { ...n.reported, ...e.reported }
  }
  if (e.context != null && Number.isFinite(e.context) && e.context >= 0 && e.context <= 100) {
    n.context = e.context
  }
  if (e.effort) {
    n.effort = e.effort
  }
  if (e.tasks != null) {
    n.tasks = e.tasks
  }
}

export function endPartial(n: Chat) {
  endGrown(n)
  const last = n.messages.at(-1)
  if (last) {
    last.partial = false
  }
}
