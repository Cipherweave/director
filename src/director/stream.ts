import { programNotice } from './program-notice'
import { step } from './activity'
import { add, type View, type Chat } from './shared'
import type { Event } from './provider'

export function settle(n: Chat, failed: boolean, id?: string) {
  for (const m of n.messages) {
    if (m.result === 'running' && (!id || m.toolId === id)) {
      m.result = failed ? 'failed' : 'done'
    }
  }
  n.writing = false
}
function terminalText(text: string) {
  return text.replace(
    /<pasted_content id="([\w-]+)">([\s\S]*?)<\/pasted_content id="\1">/g,
    (_, _id, body: string) => body.replace(/^(?:\r?\n| )|(?:\r?\n| )$/g, '')
  )
}
export function reflect(view: View, n: Chat, e: Event) {
  if (e.user) {
    const draft = n.outgoing
    const notice = programNotice(e.user)
    if (notice) {
      add(n, notice, 'Director app')
      if (draft) {
        draft.failed = true
      }
      return
    }
    const sent = draft && !draft.failed
    const text = sent ? draft.text : n.agent === 'claude' ? terminalText(e.user) : e.user
    add(n, text, sent ? draft.from : 'You')
    n.outgoing = undefined
    n.notes = undefined
    n.computer = undefined
    if (!n.parent) {
      view.draft = false
    }
  }
  if (!e.screenState) {
    return
  }
  n.ready = e.screenState === 'ready'
  n.question = e.screenState === 'waiting'
  if (e.screenState === 'timeout') {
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
    n.state = 'Waiting'
    n.line = failed ? 'Typed but not sent: open Terminal' : 'Sending…'
  } else if (n.question) {
    n.state = 'Waiting for you'
    n.line = 'Waiting for you in Terminal'
  } else if (e.screenState === 'missing' || e.screenState === 'blocked') {
    n.state = 'Idle'
    n.line = e.screenState === 'missing' ? 'No recent signal' : 'Check Terminal to send the task'
  } else if (n.ready || e.screenState === 'idle') {
    n.state = n.parent && !n.kept && n.completedTurn ? 'Done' : 'Idle'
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
  const last = n.messages.at(-1)
  if (e.delta || e.say) {
    const pending = last?.partial ? last : undefined
    const index = e.beforeTool ? n.messages.findLastIndex((m) => m.toolId === e.beforeTool) : -1
    if (index >= 0 && e.say) {
      n.messages.splice(index, 0, { at: n.messages[index].at, from: n.name, text: e.say })
    } else if (pending) {
      pending.text = e.say ?? pending.text + (e.delta ?? '')
      pending.partial = !e.say
    } else {
      n.messages.push({ at: Date.now(), from: n.name, text: e.say ?? e.delta!, partial: !e.say })
    }
    n.writing = true
    n.line = 'Writing a reply'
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
        command: e.command
      })
    }
    n.steps = [...(n.steps ?? []).slice(-99), e.note]
  }
  if (e.finished) {
    settle(n, !!e.failed, e.finished)
  }
  if (e.note || e.finished) {
    const active = n.messages.filter((m) => m.result === 'running')
    const reads = active.filter((m) => m.text.startsWith('Reading '))
    n.line =
      reads.length > 1 && reads.length === active.length
        ? `Reading ${reads.length} files`
        : step(active.at(-1)?.text ?? e.note ?? 'Thinking')
  }
  if (e.done || e.failure) {
    settle(n, !!e.failure)
    if (last) {
      last.partial = false
    }
    if (e.done) {
      n.line = step(n.messages.findLast((m) => m.from === n.name && !m.tool)?.text ?? 'Ready')
    }
  }
}

export function properties(n: Chat, e: Event) {
  if (e.model && !e.model.startsWith('<')) {
    n.model = e.model
  }
  if (e.context != null) {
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
  const last = n.messages.at(-1)
  if (last) {
    last.partial = false
  }
}
