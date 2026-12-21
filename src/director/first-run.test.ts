import { expect, it, vi } from 'vitest'
import { hasUbuntu, setupLine } from './first-run'

vi.mock('./runtime', () => ({ guestHome: () => undefined, terminalHome: '/demo', windows: false }))

it('types one line that leaves the terminal only when it worked', () => {
  expect(setupLine('claude', 'install', true)).toBe(
    'powershell -NoProfile -ExecutionPolicy Bypass -Command "irm https://claude.ai/install.ps1 | iex" && exit'
  )
  expect(setupLine('codex', 'install', false)).toBe(
    "bash -c 'set -o pipefail; curl -fsSL https://chatgpt.com/codex/install.sh | sh' && exit"
  )
  expect(setupLine('claude', 'signIn', true)).toBe('claude auth login && exit')
  expect(setupLine('codex', 'signIn', true)).toBe('codex login && exit')
})

it('offers Ubuntu only when one named Ubuntu is installed', () => {
  const row = (name: string) =>
    `\r\nHKEY_CURRENT_USER\\Software\\Lxss\\{1}\r\n    DistributionName    REG_SZ    ${name}\r\n`
  expect(hasUbuntu(row('docker-desktop') + row('Ubuntu'))).toBe(true)
  expect(hasUbuntu(row('docker-desktop'))).toBe(false)
  expect(hasUbuntu(row('Ubuntu-24.04'))).toBe(false)
  expect(hasUbuntu('')).toBe(false)
})
