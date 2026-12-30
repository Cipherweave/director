import { afterEach, expect, it, vi } from 'vitest'

const { spawnProcess } = vi.hoisted(() => ({ spawnProcess: vi.fn() }))
vi.mock('@director/process-host', () => ({ spawnProcess }))

afterEach(() => {
  vi.unstubAllEnvs()
  vi.unstubAllGlobals()
})

it('passes the two continuation flags through WSLENV only for a Claude resume', async () => {
  vi.stubGlobal('process', Object.create(process, { platform: { value: 'win32' } }))
  vi.stubEnv('DIRECTOR_PACKAGED', '1')
  vi.stubEnv('LOCALAPPDATA', '/demo/appdata')
  vi.stubEnv('SystemRoot', '/demo/windows')
  // A chat of Director has these already: then they count as the person's own choice.
  vi.stubEnv('CLAUDE_CODE_RESUME_THRESHOLD_MINUTES', undefined)
  vi.stubEnv('CLAUDE_CODE_RESUME_TOKEN_THRESHOLD', undefined)
  const { launchProgram } = await import('./runtime')
  const flags = ['CLAUDE_CODE_RESUME_INTERRUPTED_TURN', 'CLAUDE_CODE_RESUME_SHOWS_CUT_OFF_CALLS']
  const args = ['--resume', 'saved-chat']
  launchProgram('/demo/project', 'claude', args, 'interactive', undefined, false, true)
  launchProgram('/demo/project', 'codex', args, 'interactive', undefined, false, true)
  launchProgram('/demo/project', 'claude', args, 'interactive')
  launchProgram(
    '/demo/project',
    'claude',
    ['--session-id', 'new-chat'],
    'interactive',
    undefined,
    false,
    true
  )
  for (const [index, [spec]] of spawnProcess.mock.calls.entries()) {
    for (const flag of flags) {
      expect(spec.env[flag]).toBe(index === 0 ? '1' : undefined)
      expect(spec.env.WSLENV.split(':').includes(flag + '/u')).toBe(index === 0)
    }
  }
  // Every chat that Claude opens again comes back whole, without its question about old chats.
  for (const [index, [spec]] of spawnProcess.mock.calls.entries()) {
    for (const limit of [
      'CLAUDE_CODE_RESUME_THRESHOLD_MINUTES',
      'CLAUDE_CODE_RESUME_TOKEN_THRESHOLD'
    ]) {
      const claudeAgain = index === 0 || index === 2
      expect(spec.env[limit]).toBe(claudeAgain ? '1000000000' : undefined)
      expect(spec.env.WSLENV.split(':').includes(limit + '/u')).toBe(claudeAgain)
    }
  }
  expect(spawnProcess).toHaveBeenCalledTimes(4)
})
