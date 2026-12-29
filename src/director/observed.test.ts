import { describe, expect, it } from 'vitest'
import { shellCalls, subagents, UNNAMED } from './observed'
import { describe as job, jobs, type Job } from './observed-jobs'
import { calls, plainName } from './calls'
import type { Hook } from './program-events'

const hook = (h: Partial<Hook>) =>
  ({ session_id: 's', hook_event_name: 'PreToolUse', ...h }) as Hook

describe('claude sub agents', () => {
  it('names the row by the task description, not the agent type, and says each step in plain words', () => {
    const s = subagents()
    s.note(
      hook({
        tool_name: 'Agent',
        tool_input: { description: 'Director app', subagent_type: 'general-purpose', model: 'opus' }
      })
    )
    const start = s.start(
      hook({ hook_event_name: 'SubagentStart', agent_id: 'a1', agent_type: 'general-purpose' })
    )!
    expect(start).toMatchObject({
      task_id: 'a1',
      task_type: 'agent',
      description: 'Director app',
      model: 'opus'
    })
    expect(JSON.stringify(start)).not.toMatch(/general-purpose/)
    expect(
      s.step(hook({ agent_id: 'a1', tool_name: 'Read', tool_input: { file_path: '/x/notes.md' } }))
    ).toMatchObject({ description: 'Director app', summary: 'Read notes.md' })
    expect(s.step(hook({ agent_id: 'a1', tool_name: 'Bash' }))?.summary).toBe('Run a command')
    expect(s.stop(hook({ hook_event_name: 'SubagentStop', agent_id: 'a1' }))).toMatchObject({
      status: 'completed'
    })
  })
  it('never falls back to the agent type when no description arrived', () => {
    const s = subagents()
    const start = s.start(
      hook({ hook_event_name: 'SubagentStart', agent_id: 'b', agent_type: 'general-purpose' })
    )!
    expect(start.description).toBe(UNNAMED)
    expect(JSON.stringify(start)).not.toMatch(/general-purpose/)
  })
  it('puts a sub agent started by a sub agent under its parent, and treats "inherit" as no model', () => {
    const s = subagents()
    s.note(
      hook({
        agent_id: 'w1',
        tool_name: 'Task',
        tool_input: { description: 'Inner', model: 'inherit' }
      })
    )
    const f = s.start(
      hook({ hook_event_name: 'SubagentStart', agent_id: 'w2', agent_type: 'general-purpose' })
    )!
    expect(f.parent_task_id).toBe('w1')
    expect(f.model).toBe('')
  })
})

describe('naming a process', () => {
  it('names codex exec and claude -p with their model and what they were asked', () => {
    expect(
      job({
        pid: 1,
        cmd: 'node /x/bin/codex exec -m gpt-6.2-sol --full-auto "Read the brief and do the job."'
      })
    ).toEqual({
      name: 'GPT worker',
      kind: 'worker',
      agent: 'codex',
      model: 'gpt-6.2-sol',
      about: 'Read the brief and do the job.'
    })
    expect(job({ pid: 1, cmd: 'codex exec -c model="gpt-6.1-terra" x' })?.model).toBe(
      'gpt-6.1-terra'
    )
    expect(job({ pid: 1, cmd: 'bash /usr/local/bin/codex exec x' })?.name).toBe('GPT worker')
    expect(job({ pid: 2, cmd: 'setsid nohup claude -p --model sonnet "go"' })).toMatchObject({
      name: 'Claude worker',
      agent: 'claude',
      model: 'sonnet'
    })
    // No model named: the row shows none, never a guess.
    expect(job({ pid: 2, cmd: 'claude --print "go on"' })?.model).toBeUndefined()
  })
  it('names a detached command by what it runs and ignores what the program keeps for itself', () => {
    expect(job({ pid: 3, cmd: 'sleep 600', top: true })).toMatchObject({
      name: 'Waiting',
      about: 'sleep 600'
    })
    expect(
      job({
        pid: 4,
        child: true,
        cmd: `/bin/bash -c -l "source /home/u/.claude/shell-snapshots/s.sh && eval 'npm run dev' < /dev/null"`
      })
    ).toMatchObject({ name: 'Server', about: 'npm run dev' })
    expect(job({ pid: 5, child: true, cmd: 'node mcp-server.js' })).toBeUndefined()
    expect(job({ pid: 6, top: true, cmd: 'ssh-agent -s' })).toBeUndefined()
  })
  it('never shows a key or token from a command line', () => {
    const about = job({
      pid: 8,
      top: true,
      cmd: 'curl -H "Authorization: Bearer sk-abcdefghijklmnopqrstuvwxyz0123456789" https://x.test'
    })?.about
    expect(about).toBe('curl -H Authorization: …')
    // Its quotes are gone on the map: a value of two words is hidden before that.
    const two = job({ pid: 9, top: true, cmd: 'tool --password "Wo rt1" run --user me' })?.about
    expect(two).toBe('tool --password …')
  })
  it.each([
    'bash deploy.sh --password Wort1.sh now',
    'env API_KEY="Wo rt1.sh" tool run',
    `API_KEY='Wo rt1.sh' node Wort1.js`,
    'DB_PW=Wort1 API_KEY=x tool run',
    'bash -c "tool --token Wort1.sh"',
    'run.sh --password Wort1.sh',
    'codex exec --api-key "Wo rt1 and a long sentence" "short words"',
    'codex exec --token Wort1 -m Wort1',
    'claude -p --password "Wo rt1 and more" go'
  ])('shows neither in its name nor in its line what %s hides', (cmd) => {
    const seen = job({ pid: 8, top: true, cmd })
    expect(seen).toBeDefined()
    expect(JSON.stringify(seen)).not.toMatch(/ort1|rt1|sentence|and more/)
  })
})

describe('background processes on the map', () => {
  const codex: Job = {
    pid: 7,
    ppid: 6,
    start: 70,
    cmd: 'node /x/codex exec -m gpt-6.2-sol "Do it."'
  }
  it('shows a worker while its process lives and removes the row when it ends', () => {
    const follow = jobs()
    const a = follow([codex], 1000)
    expect(a).toHaveLength(1)
    expect(a[0]).toMatchObject({
      subtype: 'task_started',
      task_type: 'worker',
      agent: 'codex',
      description: 'Do it.',
      model: 'gpt-6.2-sol',
      summary: 'Do it.',
      status: 'running'
    })
    // Nothing new to say: no frame.
    expect(follow([codex], 5000)).toEqual([])
    // Its output file moved on: the second row follows it.
    expect(follow([{ ...codex, line: 'Running the type check' }], 9000)[0]).toMatchObject({
      subtype: 'task_progress',
      summary: 'Running the type check'
    })
    expect(follow([], 130000)[0]).toMatchObject({
      subtype: 'task_notification',
      status: 'completed'
    })
  })
  it('shows one row for a launcher script, its node wrapper and the real program', () => {
    const follow = jobs()
    const frames = follow(
      [
        { pid: 10, ppid: 1, start: 1, top: true, cmd: 'bash /home/u/bin/helper.sh sol brief.md' },
        { pid: 11, ppid: 10, start: 2, cmd: 'node /x/codex exec -m gpt-6.2-sol "Do it."' },
        { pid: 12, ppid: 11, start: 3, cmd: '/x/vendor/codex exec -m gpt-6.2-sol "Do it."' }
      ],
      0
    )
    expect(frames.map((f) => f.description)).toEqual(['Do it.'])
  })
  it('shows a detached task at once', () => {
    const follow = jobs()
    expect(
      follow([{ pid: 20, start: 5, top: true, cmd: 'python3 server.py' }], 0)[0]
    ).toMatchObject({
      description: 'Server',
      task_type: 'process'
    })
  })
  const shell: Job = {
    pid: 30,
    ppid: 2,
    start: 9,
    child: true,
    cmd: `/bin/bash -c -l "eval 'npm run dev'"`
  }
  it('never shows a command that is still in the foreground', () => {
    const follow = jobs()
    expect(follow([shell], 0, false)).toEqual([])
    expect(follow([shell], 60000, false)).toEqual([])
    // It ended with its tool call.
    expect(follow([], 61000, true)).toEqual([])
  })
  it('shows the program’s own background task two seconds after its tool call returned', () => {
    const follow = jobs()
    expect(follow([shell], 0, false)).toEqual([])
    expect(follow(undefined, 1000, true)).toEqual([])
    const shown = follow(undefined, 3100, true)
    expect(shown[0]).toMatchObject({ description: 'Server', summary: 'npm run dev' })
    // Later tool calls do not hide it again.
    expect(follow([shell], 4000, false)).toEqual([])
    expect(follow([], 9000, true)[0]).toMatchObject({ status: 'completed' })
  })
  it('never shows a shell the program started outside a tool call (a server it keeps)', () => {
    const follow = jobs()
    expect(follow([shell], 0, true)).toEqual([])
    expect(follow(undefined, 60000, true)).toEqual([])
  })
})

describe('shell tool calls in flight', () => {
  it('opens on PreToolUse, closes on PostToolUse or failure, and clears when the turn ends', () => {
    const c = shellCalls()
    expect(c.quiet()).toBe(true)
    c.note(hook({ tool_name: 'Bash', tool_use_id: 't1' }))
    c.note(hook({ tool_name: 'Read', tool_use_id: 't2' }))
    expect(c.quiet()).toBe(false)
    c.note(hook({ hook_event_name: 'PostToolUse', tool_name: 'Bash', tool_use_id: 't1' }))
    expect(c.quiet()).toBe(true)
    c.note(hook({ tool_name: 'Bash', tool_use_id: 't3' }))
    c.note(hook({ hook_event_name: 'Stop' }))
    expect(c.quiet()).toBe(true)
  })
})

describe('a background task is named by the sentence its agent gave it', () => {
  const bash = (id: string, command: string, description: string, background = false) =>
    hook({
      tool_name: 'Bash',
      tool_use_id: id,
      tool_input: { command, description, run_in_background: background }
    })
  const shell = (pid: number, command: string): Job => ({
    pid,
    ppid: 2,
    start: pid,
    child: true,
    cmd: `/bin/bash -c source /home/u/.claude/shell-snapshots/s.sh && eval '${command.replaceAll("'", `'"'"'`)}' < /dev/null`
  })
  it('shows one row at once, however many processes the command has', () => {
    const known = calls()
    const follow = jobs(known)
    const run = `flock ~/.cache/heavy.lock node run.mjs 'all the tests'`
    known.note(bash('t1', run, 'Run the full site tests', true))
    const list = [
      shell(30, run),
      { pid: 31, ppid: 30, start: 2, cmd: `flock /home/u/.cache/heavy.lock node run.mjs` },
      { pid: 32, ppid: 31, start: 3, cmd: 'node run.mjs all the tests' },
      { pid: 33, ppid: 1, start: 4, top: true, cmd: '/opt/chrome/chrome_crashpad_handler --x' }
    ]
    const frames = follow(list, 0, false)
    expect(frames.map((f) => f.description)).toEqual(['Run the full site tests'])
    expect((frames[0] as { command?: string }).command).toBe(run)
    expect(follow([], 5000)[0]).toMatchObject({ status: 'completed' })
  })
  it('gives a command left running its own row, named by the call that left it', () => {
    const known = calls()
    const follow = jobs(known)
    known.note(bash('t2', 'setsid bash /x/preview.sh > /dev/null 2>&1 &', 'Start the preview'))
    const left = [
      { pid: 40, ppid: 1, start: 1, top: true, cmd: 'bash /x/preview.sh' },
      { pid: 41, ppid: 1, start: 1, top: true, cmd: 'bash /x/preview.sh --child' }
    ]
    expect(follow(left, 0, false)).toEqual([])
    follow(left, 1000)
    expect(follow(left, 3100).map((f) => f.description)).toEqual(['Start the preview'])
  })
  it('never shows a command in the foreground, and names one the program moved to the back', () => {
    const known = calls()
    const follow = jobs(known)
    known.note(bash('t3', 'npm run build', 'Build the site'))
    expect(follow([shell(50, 'npm run build')], 0, false)).toEqual([])
    expect(follow(undefined, 1000)).toEqual([])
    expect(follow(undefined, 3100).map((f) => f.description)).toEqual(['Build the site'])
  })
  it('names a worker by the call it runs in, else by its task', () => {
    const known = calls()
    const follow = jobs(known)
    const command = 'bash helper.sh sol brief.md'
    known.note(bash('t4', command, 'Second opinion on the map', true))
    const frames = follow(
      [
        shell(60, command),
        { pid: 61, ppid: 60, start: 2, cmd: 'codex exec -m gpt-6.2-sol "Do it."' }
      ],
      0,
      false
    )
    expect(frames.map((f) => [f.description, f.task_type])).toEqual([
      ['Second opinion on the map', 'worker']
    ])
  })
  it('shows its last output only when that is readable words, never a key', () => {
    const known = calls()
    const follow = jobs(known)
    known.note(bash('t5', 'npm test', 'Run the tests', true))
    const at = (line: string) =>
      (follow([{ ...shell(70, 'npm test'), line }], 0)[0] as { output?: string } | undefined)
        ?.output
    expect(at('{"a": 1, "b": 2}')).toBe('')
    expect(at('12 tests passed in 4 s')).toBe('12 tests passed in 4 s')
    expect(at(`Signed in with ${'a1'.repeat(20)} now`)).toBe('Signed in with … now')
  })
  it('falls back to a short plain name', () => {
    expect(
      [
        'pnpm vitest run',
        'bash build-packages.sh',
        'until [ -f DONE ]; do sleep 5; done',
        'npm install',
        'python3 x.py'
      ].map(plainName)
    ).toEqual(['Tests', 'Build', 'Waiting', 'Install', 'Run x.py'])
  })
})
