import { mkdtempSync, rmdirSync, writeFileSync, rmSync } from 'node:fs'
import { join } from 'node:path'

const mac = process.platform === 'darwin'
const socketLimit = mac ? 103 : 107

export function withShortSocketTemp<T>(run: () => T): T {
  const temp = process.env.TMPDIR
  if (
    process.platform === 'win32' ||
    !temp ||
    Buffer.byteLength(join(temp, 'scoped_dirXXXXXX', 'SingletonSocket')) <= socketLimit
  ) {
    return run()
  }
  process.env.TMPDIR = '/tmp'
  try {
    return run()
  } finally {
    process.env.TMPDIR = temp
  }
}

export function shortSocket(path: string) {
  if (process.platform === 'win32' || Buffer.byteLength(path) <= socketLimit) {
    return { path }
  }
  const dir = mkdtempSync('/tmp/director-')
  return {
    path: join(dir, 's'),
    release() {
      try {
        rmdirSync(dir)
      } catch {
        // An active listener still owns the directory.
      }
    }
  }
}

export function socketAddress(path: string, stagedRoot?: string) {
  const address = shortSocket(path)
  if (!stagedRoot || !address.release) {
    return { ...address, release: address.release ?? (() => {}) }
  }
  const locator = join(stagedRoot, 'director-address')
  try {
    writeFileSync(locator, address.path, { mode: 0o600 })
  } catch (error) {
    address.release()
    throw error
  }
  return {
    path: address.path,
    release() {
      try {
        rmSync(locator, { force: true })
      } finally {
        address.release?.()
      }
    }
  }
}
