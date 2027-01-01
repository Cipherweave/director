import { critical, failure } from './signals'
import { join } from 'node:path'
import { readFileSync, writeFileSync, renameSync } from 'node:fs'
import { generateKeyPairSync, createPrivateKey } from 'node:crypto'
import { root } from './runtime'
import { writeLatest } from './file-writer'
import { selfSigned, usableKey } from './remote-cert'
import type { Peer } from './remote-wire'

/** The small files of remote control. They stay on this computer and are never sent. */
export function read<T>(name: string): Partial<T> {
  try {
    const saved = JSON.parse(readFileSync(join(root, name), 'utf8'))
    if (saved && typeof saved === 'object' && !Array.isArray(saved)) return saved
    critical('remote state damaged', 'remote-store')
    return {}
  } catch (error) {
    if ((error as NodeJS.ErrnoException)?.code !== 'ENOENT') {
      critical(
        error instanceof SyntaxError ? 'remote state damaged' : 'remote state read',
        'remote-store',
        error
      )
    }
    return {}
  }
}
const newKey = () =>
  generateKeyPairSync('ec', { namedCurve: 'secp384r1' })
    .privateKey.export({ format: 'pem', type: 'pkcs8' })
    .toString()
/** `key` and `roomKey` are readable only where the system has no safe storage. */
type HostFile = {
  certificate: string
  key: string
  roomKey: string
  sealed: string
  /** "Always allow" of older versions: it lets nobody in any more. */
  devices: object
}
/** The key of this computer lies in its file as it is: the system had no safe place for it. */
export const openKey = () => !!read<HostFile>('remote-host.json').key
/**
 * The certificate of this computer with its key, and the key of its room at a relay, which is used
 * for nothing else. Made at the first share. `renew`: devices were always allowed before, and must
 * be trusted anew.
 */
export function hostStore(safe?: Safe) {
  const name = 'remote-host.json'
  const saved = read<HostFile>(name)
  const usable = !!safe && !safe.gap()
  let own: Partial<Pick<HostFile, 'key' | 'roomKey'>> = saved
  if (saved.sealed) {
    if (!usable) {
      throw new Error(LOCKED)
    }
    // It stays where it is when it cannot be opened: other computers know this one by it.
    own = JSON.parse(safe.open(saved.sealed))
  }
  const made = usableKey(own.key) && saved.certificate ? undefined : selfSigned()
  const certificate = made?.certificate ?? saved.certificate!
  const keys = {
    key: made?.key ?? own.key!,
    roomKey: usableKey(own.roomKey) ? own.roomKey! : newKey()
  }
  const renew = Object.keys(saved.devices ?? {}).length > 0
  /** Waited for: nobody may be let in with keys, or by an old room, that are not the saved ones. */
  const save = (keys: { key: string; roomKey: string }) => {
    const path = join(root, name)
    const sealed = usable ? { sealed: safe.seal(JSON.stringify(keys)) } : keys
    writeFileSync(`${path}.next`, JSON.stringify({ certificate, ...sealed }), { mode: 0o600 })
    renameSync(`${path}.next`, path)
  }
  if (made || keys.roomKey !== own.roomKey || saved.devices || (usable && !saved.sealed)) {
    save(keys)
  }
  return {
    certificate,
    ...keys,
    renew,
    /** Another room at the relay: whoever knew the old one finds nobody there. */
    newRoom() {
      const roomKey = newKey()
      save({ key: keys.key, roomKey })
      this.roomKey = roomKey
    }
  }
}
export type RemoteTab = { id: string; peer: Peer; name: string }
/** A computer that trusts this one: opened again with its password, without a new link. */
/** met: it let this one in at least once. */
export type Computer = { id: string; name: string; peer: Peer; met?: boolean }
/** The system's safe storage (safe-key.ts). `gap` says why there is none here. */
export type Safe = {
  gap: () => string | undefined
  seal: (text: string) => string
  open: (sealed: string) => string
}
/** `key` is the readable form of older versions. */
type GuestFile = { key: string; sealed: string; tabs: RemoteTab[]; computers: Computer[] }
const LOCKED =
  'The saved key of this computer cannot be opened. Unlock the system keyring and start Director again.'
/**
 * This device's own key, made the first time it connects somewhere, its open remote tabs and the
 * computers that trust it. On disk the key is only ever sealed by the system's safe storage; where
 * there is none it lives as long as the program.
 */
export function guestStore(safe: Safe) {
  const saved = read<GuestFile>('remote-guest.json')
  let tabs = Array.isArray(saved.tabs) ? saved.tabs : []
  let computers = Array.isArray(saved.computers) ? saved.computers : []
  let sealed = typeof saved.sealed === 'string' ? saved.sealed : undefined
  let why: string | undefined
  let text = ''
  let asked = false
  const seal = (pem: string) => {
    try {
      sealed = safe.seal(pem)
    } catch {
      why = 'The system did not let Director keep its key.'
    }
  }
  /**
   * The system is asked about its safe storage only when a key is needed: somebody who never
   * connects anywhere is never shown a keyring's question.
   */
  function ask() {
    if (asked) {
      return
    }
    asked = true
    why = safe.gap()
    if (why || !sealed) {
      return
    }
    try {
      text = safe.open(sealed)
    } catch {
      // The sealed key is left where it is.
    }
    if (!usableKey(text)) {
      text = ''
      why = LOCKED
    }
  }
  const file = () => ({ sealed, tabs, computers })
  const save = () => writeLatest(join(root, 'remote-guest.json'), JSON.stringify(file()))
  /** Nobody waits for it: whatever relies on the key saves this file again itself. */
  const saveAside = () =>
    void save().catch((error: unknown) => failure('save computers', error, 'remote-store'))
  if (saved.key !== undefined) {
    // A readable key of an older version is moved over once, and then it is gone.
    ask()
    if (!why && !sealed && usableKey(saved.key)) {
      text = saved.key!
      seal(text)
    }
    saveAside()
  }
  return {
    tabs: () => tabs,
    computers: () => computers,
    /** Why this computer cannot keep its key, and so cannot be trusted. */
    gap: () => (ask(), why),
    keep(list: RemoteTab[]) {
      tabs = list
      if (tabs.length && !text) {
        this.key()
      }
      return text || tabs.length ? save() : Promise.resolve()
    },
    remember(computer: Computer) {
      ask()
      if (why) {
        return Promise.resolve()
      }
      computers = [...computers.filter((c) => c.id !== computer.id), computer]
      return save()
    },
    forget(id: string) {
      computers = computers.filter((c) => c.id !== id)
      // Nobody is left who knows a key that cannot be opened: the next one is new.
      ask()
      if (!computers.length && why === LOCKED) {
        sealed = why = undefined
        text = ''
      }
      return save()
    },
    key() {
      ask()
      if (!text) {
        text = newKey()
        if (!why) {
          seal(text)
          saveAside()
        }
      }
      return createPrivateKey(text)
    }
  }
}
