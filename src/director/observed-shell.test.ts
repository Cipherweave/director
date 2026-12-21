import { describe, expect, it } from 'vitest'
import { jobs, type Job } from './observed-jobs'
import { calls } from './calls'
import type { Hook } from './program-events'

const bash = (id: string, command: string, description: string) =>
  ({
    session_id: 's',
    hook_event_name: 'PreToolUse',
    tool_name: 'Bash',
    tool_use_id: id,
    tool_input: { command, description }
  }) as Hook

describe('a tool shell left running a command', () => {
  it('finds a command the agent left running, though its tool shell sits under the helper', () => {
    // What the process list really shows: the wrapper's boilerplate first, then the command it evaluates.
    const known = calls()
    const follow = jobs(known)
    known.note(
      bash('t6', 'cd /tmp/s && nohup bash p5b.sh > p5b.out 2>&1 & echo started', 'Own test run')
    )
    const wrapper: Job = {
      pid: 80,
      ppid: 1,
      start: 8,
      top: true,
      cmd: `/bin/bash -c "source /home/u/.claude/shell-snapshots/snapshot-bash-x.sh 2>/dev/null || true && export CLAUDE_PLUGIN_DATA='/home/u/.claude/plugins/data/p' && eval 'cd /tmp/s && nohup bash p5b.sh > p5b.out 2>&1 & echo started' < /dev/null && pwd -P >| /tmp/c"`
    }
    expect(follow([wrapper], 0, false)).toEqual([])
    follow([wrapper], 1000)
    expect(follow([wrapper], 3100).map((f) => f.description)).toEqual(['Own test run'])
  })
})
