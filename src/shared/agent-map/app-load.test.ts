import { expect, it } from 'vitest'
import { fit } from './resources'

it('holds automatic starts when the app is struggling even with enough memory', () => {
  const c = {
    at: 1,
    memory: { free: 20 * 1024 ** 3, total: 32 * 1024 ** 3 },
    agents: [],
    limits: [],
    appBusy: true
  }
  expect(fit(c)).toMatchObject({
    room: 0,
    reason: 'app load',
    why: 'The app is busy. Waiting for it to catch up.'
  })
  expect(fit({ ...c, appBusy: false }).room).toBeGreaterThan(0)
})
