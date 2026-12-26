import { describe, expect, it, vi } from 'vitest'
import { hangsOnTerminal, startedFree } from './own-start'

const start = (extra = {}) => ({
  platform: 'win32',
  env: { PATH: 'x' } as NodeJS.ProcessEnv,
  args: ['--lang=de'],
  attached: () => true,
  ...extra
})
const runs = (pid?: number) => {
  const child = { pid, on: vi.fn(), unref: vi.fn() }
  return vi.fn(() => child) as never as Parameters<typeof startedFree>[1] & ReturnType<typeof vi.fn>
}

describe('started from a terminal window', () => {
  it('starts itself once more, free of that window, with the same arguments', () => {
    const run = runs(7)
    expect(startedFree(start(), run)).toBe(true)
    const [program, args, options] = run.mock.calls[0]
    expect([program, args]).toEqual([process.execPath, ['--lang=de']])
    expect(options).toMatchObject({ detached: true, stdio: 'ignore' })
    expect(options.env).toEqual({ PATH: 'x', ELECTRON_NO_ATTACH_CONSOLE: '1' })
    // The copy it started does not do it again.
    expect(hangsOnTerminal(start({ env: options.env }))).toBe(false)
  })
  it('stays when nothing holds it, on another system, or when a check follows this process', () => {
    for (const other of [
      { attached: () => false },
      { platform: 'linux' },
      { env: { DIRECTOR_BACKGROUND_LAUNCH: '1' } },
      { args: ['--remote-debugging-port=9222'] }
    ]) {
      const run = runs(7)
      expect(startedFree(start(other), run)).toBe(false)
      expect(run).not.toHaveBeenCalled()
    }
  })
  it('goes on as it is when the second copy could not start', () => {
    expect(startedFree(start(), runs(undefined))).toBe(false)
  })
})
