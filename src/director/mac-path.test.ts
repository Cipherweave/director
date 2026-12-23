import { describe, expect, it } from 'vitest'
import { macPath, readPath } from './mac-path'

describe('the PATH of the person own shell', () => {
  it('is found between what their startup files print', () => {
    const said = 'Welcome!\ndirector-path:/old\n\ndirector-path:/opt/homebrew/bin:/usr/bin\nBye'
    expect(readPath(said)).toEqual(['/opt/homebrew/bin', '/usr/bin'])
    expect(readPath('Welcome!')).toEqual([])
  })

  it.skipIf(process.platform === 'win32')('is asked from a real shell', async () => {
    const dirs = await macPath({
      SHELL: '/bin/bash',
      HOME: '/nowhere',
      PATH: '/usr/bin:/bin:/some place'
    })
    expect(dirs).toContain('/usr/bin')
  })
})
