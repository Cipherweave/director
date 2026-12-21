import { expect, it } from 'vitest'
import { onlyInstall } from './ready-state'

it('a wait only for the install is ready, not work in progress', () => {
  expect(onlyInstall('Director: install ac190330 and verify app opens to terminal')).toBe(true)
  expect(onlyInstall('Director: join orca branch x commit 39ac2325, build/install and verify')).toBe(true)
})

it('a wait on the person or a real blocker still blocks', () => {
  expect(onlyInstall('Sam: answer which price, then install')).toBe(false)
  expect(onlyInstall('Needs the firewall rule applied with admin')).toBe(false)
  expect(onlyInstall(undefined)).toBe(false)
})
