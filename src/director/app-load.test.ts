import { expect, it, vi } from 'vitest'
import { appBusy } from './app-load'
import { fit } from '../shared/agent-map/resources'

it('holds room after a real main thread stall', async () => {
  await new Promise((resolve) => setTimeout(resolve, 60))
  const stop = performance.now() + 650
  while (performance.now() < stop) {
    /* simulate a blocked main thread */
  }
  await new Promise((resolve) => setTimeout(resolve, 60))
  const appBusyNow = appBusy()
  expect(appBusyNow).toBe(true)
  const computer = {
    at: Date.now(),
    memory: { free: 20 * 1024 ** 3, total: 32 * 1024 ** 3 },
    agents: [],
    limits: [],
    appBusy: appBusyNow
  }
  expect(fit(computer)).toMatchObject({ room: 0, reason: 'app load' })
  expect(appBusy()).toBe(true)
  const now = Date.now()
  const clock = vi.spyOn(Date, 'now').mockReturnValue(now + 10001)
  expect(appBusy()).toBe(false)
  clock.mockRestore()
})
