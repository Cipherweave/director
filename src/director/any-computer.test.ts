import { expect, it, vi } from 'vitest'
import { once } from 'node:events'
import { connect, createServer } from 'node:net'
import { fitWindow, minimumWindow } from './window-bounds'
import { socketAddress } from './socket-path'
import { mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { folderFits, initial, presetFolder, validSettings } from './preferences'
import { programScreen } from './program-screen'
import { terminalDialog } from './terminal-dialog'
import type { Event } from './provider'

it('keeps a visibly opening terminal out of connection loss', async () => {
  vi.useFakeTimers()
  const states: Event['screenState'][] = []
  const guard = programScreen(
    '',
    (event) => states.push(event.screenState),
    () => {},
    () => false,
    () => {}
  )
  try {
    await vi.advanceTimersByTimeAsync(11000)
    expect(states).not.toContain('timeout')
    guard.feed(Buffer.from('Loading provider…'))
    await vi.advanceTimersByTimeAsync(500)
    guard.event('SessionStart')
    await vi.advanceTimersByTimeAsync(35000)
    expect(states).toContain('opening')
    expect(states).not.toContain('missing')
    expect(states).not.toContain('timeout')
  } finally {
    guard.close()
    vi.useRealTimers()
  }
})

it('does not recognize a quoted heading without Codex review controls', () => {
  expect(terminalDialog('• The heading looked like this:\n\n  Hooks need review\n\n› ')).toBe('')
})

it('accepts a complete qualified model ID in presets', () => {
  expect(
    validSettings({ ...initial, helper: { agent: 'codex', model: 'vendor/model_name:preview' } })
  ).toBe(true)
})

it('uses role folders only on the system where they were selected', () => {
  const windows = { folder: 'Q:\\Équipe Nord', ubuntuFolder: '/home/guest/演奏会 台本' }
  expect(presetFolder(windows, true, true)).toBe('/home/guest/演奏会 台本')
  expect(presetFolder(windows, true, false)).toBe('Q:\\Équipe Nord')
  expect(presetFolder({ folder: 'D:\\Demo' }, true, true)).toBeUndefined()
  expect(presetFolder({ folder: '/home/demo/work' }, true, false)).toBeUndefined()
  expect(presetFolder({ folder: '/home/demo/work' }, true, true)).toBe('/home/demo/work')
  expect(presetFolder({ ...windows, ubuntuFolder: '' }, true, true)).toBeUndefined()
  expect(folderFits('\\\\wsl.localhost\\Ubuntu\\home', true, false)).toBe(false)
  expect(folderFits('\\\\fileserver\\Share\\研究', true, false)).toBe(true)
})

it('fits oversized saved bounds into a 683 by 384 logical work area', () => {
  const area = { x: -683, y: 0, width: 683, height: 384 }
  expect(minimumWindow(area)).toEqual({ minWidth: 620, minHeight: 384 })
  expect(fitWindow({ x: 300, y: -50, width: 1440, height: 900 }, area)).toEqual({
    x: -683,
    y: 0,
    width: 683,
    height: 384
  })
})

it.skipIf(process.platform !== 'linux')('binds a socket for a multibyte home path', async () => {
  const root = mkdtempSync('/tmp/director-test-')
  const address = socketAddress(join(root, '界'.repeat(50), 'director.sock'), root)
  const server = createServer()
  try {
    expect(Buffer.byteLength(address.path)).toBeLessThanOrEqual(107)
    expect(statSync(join(address.path, '..')).mode & 0o777).toBe(0o700)
    expect(readFileSync(join(root, 'director-address'), 'utf8')).toBe(address.path)
    server.listen(address.path)
    await once(server, 'listening')
    const client = connect(address.path)
    await once(client, 'connect')
    client.destroy()
  } finally {
    if (server.listening) {
      server.close()
      await once(server, 'close')
    }
    address.release()
    expect(() => statSync(join(root, 'director-address'))).toThrow()
    rmSync(root, { recursive: true })
  }
})
