import { safeStorage } from 'electron'

/**
 * Keys on disk are sealed by Windows (DPAPI), the Mac Keychain or the Linux keyring. That keeps
 * them out of copies of the disk and away from other accounts; a program that runs as the same
 * person can still ask the system to open them.
 */
export function gap() {
  // Linux without a keyring "encrypts" with a password everybody knows: that is not safe storage.
  const open =
    process.platform === 'linux' &&
    ['basic_text', 'unknown'].includes(safeStorage.getSelectedStorageBackend())
  return !open && safeStorage.isEncryptionAvailable()
    ? undefined
    : 'This computer has no safe place for its key (no keyring is running).'
}
/** The text sealed, as base64. Throws where there is no safe storage: nothing is written readable. */
export function seal(text: string) {
  const why = gap()
  if (why) {
    throw new Error(why)
  }
  return safeStorage.encryptString(text).toString('base64')
}
export const open = (sealed: string) => safeStorage.decryptString(Buffer.from(sealed, 'base64'))
