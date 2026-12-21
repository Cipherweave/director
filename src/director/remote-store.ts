import { join } from 'node:path'
import { readFileSync, writeFileSync, renameSync } from 'node:fs'
import { generateKeyPairSync, createPrivateKey } from 'node:crypto'
import { root } from './runtime'
import { writeLatest } from './file-writer'
import { selfSigned, usableKey } from './remote-cert'
import type { Peer } from './remote-wire'

/** The two small files of remote control. Both stay on this computer and are never sent. */
function read<T>(name: string): Partial<T> {
  try {
    return JSON.parse(readFileSync(join(root, name), 'utf8'))
  } catch {
    return {}
  }
}
function write(name: string, value: unknown) {
  const path = join(root, name)
  writeFileSync(`${path}.next`, JSON.stringify(value), { mode: 0o600 })
  renameSync(`${path}.next`, path)
}
/** A device that was always allowed: for one Director, with the rights it was given then. */
export type Device = {
  name: string
  key: string
  added: number
  run: string
  rights: 'view' | 'full'
}
type HostFile = { certificate: string; key: string; devices: Record<string, Device> }
/** The host's key pair and certificate, made at the first share, and the devices always allowed. */
export function hostStore() {
  const saved = read<HostFile>('remote-host.json')
  const made = usableKey(saved.key) && saved.certificate ? undefined : selfSigned()
  const file: HostFile = {
    certificate: made?.certificate ?? saved.certificate!,
    key: made?.key ?? saved.key!,
    devices: saved.devices && typeof saved.devices === 'object' ? saved.devices : {}
  }
  const save = () => writeLatest(join(root, 'remote-host.json'), JSON.stringify(file))
  if (made) {
    write('remote-host.json', file)
  }
  return { ...file, devices: file.devices, save }
}
export type RemoteTab = { id: string; peer: Peer; name: string }
type GuestFile = { key: string; tabs: RemoteTab[] }
/** This device's own key, made the first time it connects somewhere, and its open remote tabs. */
export function guestStore() {
  const saved = read<GuestFile>('remote-guest.json')
  let text = usableKey(saved.key) ? saved.key! : ''
  let tabs = Array.isArray(saved.tabs) ? saved.tabs : []
  const save = () =>
    writeLatest(join(root, 'remote-guest.json'), JSON.stringify({ key: text, tabs }))
  return {
    tabs: () => tabs,
    keep(list: RemoteTab[]) {
      tabs = list
      if (tabs.length && !text) {
        this.key()
      }
      if (text || tabs.length) {
        return save()
      }
      return Promise.resolve()
    },
    key() {
      if (!text) {
        const pair = generateKeyPairSync('ec', { namedCurve: 'secp384r1' })
        text = pair.privateKey.export({ format: 'pem', type: 'pkcs8' }).toString()
        write('remote-guest.json', { key: text, tabs })
      }
      return createPrivateKey(text)
    }
  }
}
