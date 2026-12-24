import { describe, expect, it, vi } from 'vitest'

const system = vi.hoisted(() => ({ available: true, backend: 'gnome_libsecret' }))
vi.mock('electron', () => ({
  safeStorage: {
    isEncryptionAvailable: () => system.available,
    getSelectedStorageBackend: () => system.backend,
    encryptString: (text: string) => Buffer.from(text).reverse(),
    decryptString: (sealed: Buffer) => Buffer.from(sealed).reverse().toString()
  }
}))

import { gap, open, seal } from './safe-key'

describe('the safe storage of keys', () => {
  it('seals and opens, and refuses where the system has none', () => {
    const sealed = seal('a key')
    expect(sealed).not.toContain('a key')
    expect(open(sealed)).toBe('a key')
    system.available = false
    expect(gap()).toContain('no safe place')
    expect(() => seal('a key')).toThrow('no safe place')
    system.available = true
  })
  it.runIf(process.platform === 'linux')('counts a Linux without a keyring as none', () => {
    for (const backend of ['basic_text', 'unknown']) {
      system.backend = backend
      expect(() => seal('a key')).toThrow('no safe place')
    }
    system.backend = 'kwallet6'
    expect(gap()).toBeUndefined()
  })
})
