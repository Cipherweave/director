import { afterEach, describe, expect, it, vi } from 'vitest'
import { jobs, type Job } from './observed-jobs'
import { calls, plainName, UNKNOWN } from './calls'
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

// The process lists of GPT helpers as Codex 0.180.0 and 0.160.0 make them.
describe('a command that a GPT helper left running', () => {
  afterEach(() => vi.useRealTimers())
  const codex = '/x/codex-linux-x64/vendor/x86_64-unknown-linux-musl/bin'
  const keepers: Job[] = [
    { pid: 10, ppid: 5, child: true, cmd: '/init /mnt/c/v1.0/powershell.exe -NoProfile' },
    { pid: 11, ppid: 5, child: true, cmd: '/app/bin/ubuntu/director --director-mcp' },
    { pid: 12, ppid: 5, child: true, cmd: `${codex}/codex-code-mode-host --listen grpc+stdio://` },
    { pid: 13, ppid: 5, child: true, cmd: 'node /home/u/mcp/server.js' }
  ]
  const script = 'cd ../w\nexport P=notes ART="$PWD/full"\n$PY -B "$P"/make_report.py "$ART"'
  /** What the map is told in each second after the command began. */
  function watch(command: string, list: Job[], seconds: number, before = keepers) {
    vi.useFakeTimers({ now: 1_000_000 })
    const known = calls()
    const follow = jobs(known, true)
    expect(follow(before, Date.now(), true)).toEqual([])
    vi.advanceTimersByTime(3000)
    known.note(bash('t1', command, ''))
    const told: [number, string | undefined, string | undefined][] = []
    for (let s = 1; s <= seconds; s++) {
      vi.advanceTimersByTime(1000)
      // No end of the call is told while it runs, so it never counts as quiet.
      for (const f of follow([...before, ...list], Date.now(), false)) {
        told.push([s, f.subtype, f.description])
      }
    }
    const end = follow(before, Date.now(), false).map((f) => f.subtype)
    return { told, end }
  }
  const run = (pid: number, cmd: string): Job => ({ pid, ppid: 5, start: pid, child: true, cmd })
  /** The rows after `calls` were told at once and these processes ran for twelve seconds. */
  function both(commands: string[], list: Job[]) {
    vi.useFakeTimers({ now: 1_000_000 })
    const known = calls()
    const follow = jobs(known, true)
    commands.forEach((command, i) => known.note(bash(`t${i}`, command, '')))
    vi.advanceTimersByTime(1000)
    const first = follow(list, Date.now(), false)
    vi.advanceTimersByTime(12_000)
    return { known, follow, told: [...first, ...follow(list, Date.now(), false)] }
  }
  it('two commands with the same program are two rows, equal to the letter or not', () => {
    const list = [run(20, 'python3 train.py --case a'), run(21, 'python3 train.py --case b')]
    const { told } = both(['python3 train.py --case a', 'python3 train.py --case b'], list)
    expect(told.map((f) => [f.subtype, f.summary])).toEqual([
      ['task_started', 'python3 train.py --case a'],
      ['task_started', 'python3 train.py --case b']
    ])
    vi.useRealTimers()
    const equal = both(['npm test', 'npm test'], [run(20, 'npm test'), run(21, 'npm test')])
    expect(new Set(equal.told.map((f) => f.task_id)).size).toBe(2)
  })
  it.each([
    ['equal', 'nohup python3 serve.py > a.log 2>&1 &', 'nohup python3 serve.py > a.log 2>&1 &', ''],
    ['almost', 'nohup python3 serve.py --port 1 &', 'nohup python3 serve.py --port 2 &', ' --port ']
  ])('two commands left running by Claude at once are two rows (%s)', (_, one, two, port) => {
    vi.useFakeTimers({ now: 1_000_000 })
    const known = calls()
    const follow = jobs(known)
    known.note(bash('t1', one, 'Start the first'))
    known.note(bash('t2', two, 'Start the second'))
    const left = [1, 2].map((n) => ({
      pid: 40 + n,
      ppid: 1,
      start: n,
      top: true,
      cmd: `python3 serve.py${port && port + n}`
    }))
    const told = [0, 1000, 3100, 6000].flatMap((at) => follow(left, 1_000_000 + at))
    expect(told.map((f) => f.description).toSorted()).toEqual([
      'Start the first',
      'Start the second'
    ])
    // The first ends: its own row goes, not the other's.
    const end = follow(left.slice(1), 1_010_000)
    expect(end.map((f) => [f.subtype, f.description])).toEqual([
      ['task_notification', port ? 'Start the first' : expect.stringContaining('Start the')]
    ])
  })
  it('one left running with two processes stays one row, though the same ran an hour before', () => {
    vi.useFakeTimers({ now: 1_000_000 })
    const known = calls()
    const follow = jobs(known)
    known.note(bash('t1', 'setsid bash /x/preview.sh &', 'Start the preview'))
    vi.advanceTimersByTime(3_600_000)
    known.note(bash('t2', 'setsid bash /x/preview.sh &', 'Start it again'))
    const left = [
      { pid: 40, ppid: 1, start: 1, top: true, cmd: 'bash /x/preview.sh' },
      { pid: 41, ppid: 1, start: 1, top: true, cmd: 'bash /x/preview.sh --child' }
    ]
    const told = [0, 1000, 3100, 6000].flatMap((at) => follow(left, Date.now() + at))
    expect(told.map((f) => f.description)).toEqual(['Start it again'])
  })
  it('one command with two programs stays one row, also when it ran before', () => {
    const command = 'npm test | tee out.log'
    const { told } = both([command, command], [run(20, 'npm test'), run(21, 'tee out.log')])
    expect(told).toHaveLength(1)
  })
  it('a command that runs on is not over because many others followed it', () => {
    const list = [run(20, 'python3 train.py')]
    const { known, follow, told } = both(['python3 train.py'], list)
    expect(told).toHaveLength(1)
    for (let i = 0; i < 300; i++) {
      known.note(bash(`x${i}`, 'python3 train.py --quick', ''))
    }
    vi.advanceTimersByTime(1000)
    expect(follow(list, Date.now(), false)).toEqual([])
    expect(follow([], Date.now(), false)).toMatchObject([
      { subtype: 'task_notification', task_id: told[0].task_id }
    ])
  })
  it('no piece of a password becomes the name of a row', () => {
    const { told } = both(
      [`python3 job.py --password 'abc;demoSecret9'`],
      [run(20, 'python3 job.py --password abc;demoSecret9')]
    )
    expect(told.map((f) => f.description)).toEqual(['Run job.py'])
    for (const [command, name] of [
      [`API_KEY=demoSecret9 ./deploy`, 'Run deploy'],
      [`cd /x && DB_PASS='a;demoSecret9' LOG=1 ./deploy`, 'Run deploy'],
      [`PASSWORD='abc;demoSecret9 x' ./deploy --token 'a;demoSecret8'`, 'Run deploy'],
      [`PASSWORD=abc\\;demoSecret9 ./deploy`, UNKNOWN],
      [`PASSWORD="a\\";demoSecret9" ./deploy`, UNKNOWN],
      [`PASSWORD='abc;demoSecret9`, UNKNOWN],
      [`./deploy --password "a;demoSecret9"`, 'Run deploy']
    ]) {
      expect([command, plainName(command)]).toEqual([command, name])
    }
    expect(JSON.stringify(told)).not.toMatch(/demoSecret9|abc/)
    vi.useRealTimers()
    const said = calls()
    said.note(bash('t1', 'x', 'Log in with --password demoSecret9'))
    expect(said.shell(1, 'x')).toBeUndefined()
    said.note(bash('t2', 'node login.js', 'Log in with --password demoSecret9'))
    expect(said.shell(2, 'node login.js')!.name).toBe('Log in with --password …')
  })
  it('is a row after ten seconds though no shell is left around it, until it ends', () => {
    const python = {
      pid: 20,
      ppid: 5,
      child: true,
      cmd: '/v/bin/python -B notes/make_report.py /w/full'
    }
    const workers = { pid: 21, ppid: 20, cmd: '/v/bin/python -B -m pytest -n 2' }
    expect(watch(script, [python, workers], 30)).toEqual({
      told: [[11, 'task_started', 'Run make_report.py']],
      end: ['task_notification']
    })
    expect(watch(script, [python], 9).told).toEqual([])
  })
  it('never shows what a variable of the command became', () => {
    vi.useFakeTimers({ now: 1_000_000 })
    const known = calls()
    const follow = jobs(known, true)
    known.note(bash('t1', 'python3 load.py --password "$PW"', ''))
    const ran = { pid: 20, ppid: 5, child: true, cmd: 'python3 load.py --password hunter2' }
    follow([ran], Date.now(), false)
    vi.advanceTimersByTime(11000)
    const told = JSON.stringify(follow([ran], Date.now(), false))
    expect(told).toContain('load.py')
    expect(told).not.toContain('hunter2')
  })
  it('is not named by a word it was given: that may be a key', () => {
    const list = [{ pid: 20, ppid: 5, child: true, cmd: 'python3 - hunterkey rows.csv' }]
    const { told } = watch('python3 - "$TOKEN" rows.csv < job.py', list, 20)
    expect(told).toHaveLength(1)
    expect(JSON.stringify(told)).not.toContain('hunterkey')
    for (const cmd of ['node - hunterkey rows.csv', 'python3 -X dev x.csv hunterkey.py rows.csv']) {
      const again = watch('node - "$TOKEN" rows.csv < job.js', [{ ...list[0], cmd }], 20).told
      expect(again).toHaveLength(1)
      expect(JSON.stringify(again)).not.toContain('hunterkey')
    }
  })
  it('is a row for each of two that differ only in how long they sleep', () => {
    vi.useFakeTimers({ now: 1_000_000 })
    const known = calls()
    known.note(bash('t1', 'sleep 60', ''))
    known.note(bash('t2', 'sleep 600', ''))
    expect(known.ran('sleep 60', Date.now())?.id).toBe('t1')
    expect(known.ran('sleep 600', Date.now())?.id).toBe('t2')
  })
  it('is a row too when it only sleeps', () => {
    const list = [{ pid: 20, ppid: 5, child: true, cmd: 'sleep 60' }]
    expect(watch('sleep 60', list, 20).told).toEqual([[11, 'task_started', 'Waiting']])
  })
  it('is found inside the sandbox of Codex', () => {
    const inside: Job[] = [
      {
        pid: 30,
        ppid: 5,
        child: true,
        cmd: '/h/arg0/codex-linux-sandbox --command-cwd /w --permission'
      },
      { pid: 31, ppid: 30, cmd: 'bwrap --as-pid-1 --ro-bind / /' },
      { pid: 32, ppid: 31, cmd: 'codex-linux-sandbox --launcher-statm-fd=6 --command-cwd /w' },
      { pid: 33, ppid: 32, cmd: 'timeout 530 bash -c "npx vitest run a.test.ts; echo done"' },
      { pid: 34, ppid: 33, cmd: 'bash -c "npx vitest run a.test.ts; echo done"' }
    ]
    expect(
      watch("timeout 530 bash -c 'npx vitest run a.test.ts; echo done'", inside, 20).told
    ).toEqual([[11, 'task_started', 'Tests']])
  })
  it('is found below the launcher of Codex 0.160', () => {
    const launched = {
      pid: 6,
      ppid: 5,
      child: true,
      cmd: `${codex}/codex --no-daemon --model gpt-6.2-sol`
    }
    const python = { pid: 20, ppid: 6, cmd: 'python -B notes/make_report.py /w/full' }
    expect(watch(script, [python], 20, [launched]).told).toHaveLength(1)
  })
  it('is never one of the programs that Codex keeps for itself', () => {
    expect(watch('node server.js --init; cat powershell.exe.txt', [], 40).told).toEqual([])
  })
})
