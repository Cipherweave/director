// What a terminal session shows on the map beyond its own turns: its sub agents, the processes
// it started, its to-do list and the model it really runs. Observes only; never writes to it.
import { critical, helperDiagnostic } from './signals'
import type { terminalReport } from './terminal-report'
import { jobList, reportJob } from '../main/memory/map-computer'
import { lastModel, type Hook } from './program-events'
import { subIdentity } from './sub-identity'
import { subagents, shellCalls } from './observed'
import { jobs } from './observed-jobs'
import { calls as commandCalls } from './calls'
import { noteRunning } from './earlier-chat'
import { noteQueued } from './checklist-transcript'
import type { Chat } from './shared'
import type { Event } from './provider'

export function childSession(agent: Chat['agent'], conversation: string, f: Hook) {
  return (
    agent === 'codex' &&
    !!f.agent_id &&
    f.session_id === f.agent_id &&
    conversation !== f.session_id
  )
}

export function programObserver(
  node: Chat,
  folder: string,
  receive: (e: Event) => void,
  closed: () => boolean
) {
  const sub = subagents()
  const known = commandCalls()
  const follow = jobs(known, node.agent === 'codex')
  const calls = shellCalls()
  const born = Date.now()
  let spoken = ''
  // The model that wrote the newest reply of this run, read from the session's own transcript.
  // A session opened by id often starts without saying which model it runs.
  async function readModel(f: Hook) {
    const reported = await lastModel(node, folder, f, born).catch(() => undefined)
    const now = `${reported?.model} ${reported?.effort}`
    if (reported && now !== spoken && !closed()) {
      spoken = now
      receive({ reported })
    }
  }
  const show = (list?: ReturnType<typeof jobList>) => {
    for (const native of follow(list, Date.now(), calls.quiet())) {
      receive({ native })
    }
  }
  // A background task is told from a foreground command two seconds after the tool calls end.
  const watch = setInterval(() => !closed() && show(), 2000)
  watch.unref()
  function lineReceived(
    line: string,
    pid: number,
    report: ReturnType<typeof terminalReport>,
    record: (reason: string) => void
  ) {
    if (closed() || !pid || report.command(line) || report.fate(line)) {
      return
    }
    const diagnostic = helperDiagnostic(line)
    if (diagnostic) {
      critical('helper reported failure', 'program-observe')
      record(diagnostic)
      report.diagnostic(diagnostic)
      return
    }
    report.stray(line)
    const list = jobList(line)
    if (list) {
      show(list)
    }
    const tasks = reportJob(pid, line) ?? node.tasks
    if (tasks !== node.tasks) {
      receive({ tasks })
    }
  }
  return {
    /** Every hook of the session, once it is known to be this session's. */
    async hook(f: Hook) {
      const name = f.hook_event_name
      calls.note(f)
      known.note(f)
      if (name === 'PreToolUse' && !f.agent_id && node.parent === null) {
        noteQueued(node, f.tool_input?.command)
      }
      // Some programs write the child file only after the start hook, or omit that hook.
      const start = name === 'SubagentStart'
      if (
        f.agent_id &&
        (start || (sub.unnamed(f.agent_id) && (name === 'PreToolUse' || name === 'SubagentStop')))
      ) {
        const identity =
          node.agent === 'codex' || !start
            ? await subIdentity(node, folder, f).catch(() => undefined)
            : undefined
        if (closed()) {
          return
        }
        if (start || identity || name === 'PreToolUse') {
          receive({ native: sub.start(f, identity) })
        }
      }
      if (name === 'SubagentStop' || (name === 'Stop' && f.agent_id)) {
        const frame = sub.stop(f)
        if (frame) {
          receive({ native: frame })
        }
      } else if (name === 'Stop') {
        noteRunning(f.session_id, f.running)
        void readModel(f)
      } else if (name === 'PreToolUse') {
        sub.note(f)
        const inside = sub.step(f)
        if (inside) {
          receive({ native: inside })
        }
        if (!f.agent_id && !spoken) {
          void readModel(f)
        }
        // The program's own list and plan go to the checklist as they are.
        const input = f.agent_id ? undefined : f.tool_input
        if (f.tool_name === 'TodoWrite' && Array.isArray(input?.todos)) {
          receive({
            native: {
              type: 'assistant',
              message: { content: [{ type: 'tool_use', name: 'TodoWrite', input }] }
            }
          })
        }
        if (f.tool_name === 'update_plan' && Array.isArray(input?.plan)) {
          receive({ native: { method: 'turn/plan/updated', params: { plan: input.plan } } })
        }
      }
    },
    /** A line the session's process owner wrote: its list of processes, if it is one. */
    lineReceived,
    stop: () => clearInterval(watch)
  }
}
