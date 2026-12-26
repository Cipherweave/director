import { describe, expect, it } from 'vitest'
import { plainName } from './calls'
import { subagents } from './observed'

it.each([
  [
    'cd garden; ls ~/.cache | head -3; APP=~/.cache/app setsid nohup bash seeds.sh a 1 8 > r.txt 2>&1 < /dev/null & cat notes.md | head -60; sleep 50',
    'Run seeds.sh'
  ],
  ['source .venv/bin/activate && python scripts/backfill.py --all', 'Run backfill.py'],
  ['flock ~/.cache/heavy.lock node tools/report.mjs', 'Run report.mjs'],
  ['timeout 590 /home/me/bin/pipeline2 go', 'Run pipeline2'],
  ["cat > a.sh <<'E'\nrm secret\nE\nbash a.sh", 'Run a.sh'],
  ['until curl -s x; do sleep 5; done', 'Waiting'],
  ['API_KEY=sk-123456789012345678901234567890ab ./deploy', 'Run deploy'],
  ['sk-1234567890123456789012345678901234567890', 'Background task'],
  ['cd /work', 'Background task']
])('%s', (command, name) => expect(plainName(command)).toBe(name))

it('a sub agent that hands over its report is finished, also when its end is never told', () => {
  const agents = subagents()
  const f = {
    session_id: 's',
    agent_id: 'a1',
    agent_type: 'general-purpose',
    tool_name: 'SubagentHandback'
  }
  agents.start({ ...f, hook_event_name: 'SubagentStart' })
  expect(agents.step({ ...f, hook_event_name: 'PreToolUse' })).toMatchObject({
    task_id: 'a1',
    status: 'completed'
  })
})

describe('a command whose timeout or flock has nothing after it', () => {
  // "sudo timeout" once stepped back to the start and looped forever, freezing the app.
  it('names it without hanging', () => {
    for (const command of [
      'sudo timeout',
      'nice flock',
      'env timeout -k',
      'timeout',
      'sudo timeout 5'
    ]) {
      expect(() => plainName(command)).not.toThrow()
    }
    expect(plainName('sudo timeout 20 ./seeds.sh')).toBe('Run seeds.sh')
  })
})
