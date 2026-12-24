// Two faults of the sharing before trust and password. Written so that it also runs on that version.
import { afterEach, describe, expect, it, vi } from 'vitest'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { connect } from 'node:tls'
import { generateKeyPairSync } from 'node:crypto'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import WebSocket from 'ws'

const dir = vi.hoisted(() => {
  Object.assign(globalThis, { window: { director: {} } })
  return { root: '' }
})
vi.mock('./runtime', () => ({
  get root() {
    return dir.root
  }
}))
dir.root = mkdtempSync(join(tmpdir(), 'remote-entry-'))

import { remoteHost } from './remote-host'
import { Allow } from './Share'
import * as wire from './remote-wire'
import type { View } from './shared'

let host: ReturnType<typeof remoteHost>
afterEach(() => host?.stop())

describe('who gets in', () => {
  it('nobody by the key of a device alone, also one that was let in before', async () => {
    host = remoteHost({
      changed: () => undefined,
      audit: () => undefined,
      left: () => undefined,
      run: async () => undefined
    })
    await host.act({ action: 'shareStart', text: '127.0.0.1', force: true }, 'run-1')
    const { secret, ...peer } = wire.parseLink(host.state('run-1').link!)
    const key = generateKeyPairSync('ec', { namedCurve: 'secp384r1' }).privateKey
    const answer = (more: object) =>
      new Promise<string>((done) => {
        const socket = connect({ host: peer.host, port: peer.port, rejectUnauthorized: false })
        socket.once('secureConnect', () => {
          const ws = new WebSocket(`ws://${peer.host}:${peer.port}/${peer.share}`, {
            createConnection: () => socket
          })
          ws.on('message', (data) => {
            const m = JSON.parse(data.toString())
            if (m.t !== 'nonce') {
              ws.terminate()
              return done(m.t)
            }
            const proof = wire.prove(key, m.nonce, peer.share, peer.fingerprint)
            const device = { name: 'Laptop', key: wire.publicText(key) }
            const { fingerprint } = peer
            const hello = { t: 'hello', v: wire.VERSION, device, proof, fingerprint, ...more }
            ws.send(JSON.stringify(hello))
          })
        })
      })
    expect(await answer({ secret })).toBe('welcome')
    expect(await answer({})).toBe('refused')
  })
  it('nobody by an Enter that was meant for a chat', () => {
    const asking = { run: 'r', device: 'd', name: 'Laptop', code: 'ABC-DEF', rights: 'full' }
    const view = { share: { asking: { ...asking, wrong: 0 }, trust: { password: true } } }
    const html = renderToStaticMarkup(createElement(Allow, { view: view as unknown as View }))
    // Only the field for the code has the focus; what lets somebody in cannot be pressed yet.
    const focused = html.match(/<[^>]*autofocus[^>]*>/gi) ?? []
    expect(focused.map((tag) => tag.split(' ')[0])).toEqual(['<input'])
    for (const label of ['Allow once', 'Trust this device']) {
      const button = html.split('<button').find((b) => b.includes(label))
      expect(button).toContain('disabled=""')
    }
    expect(html).not.toContain('ABC-DEF')
  })
  it('without this computer saying which Director is asked for, and from where', () => {
    const shown = (more: object) => {
      const asking = { run: 'b', device: 'd', name: 'x', rights: 'full', wrong: 0, ip: '10.0.0.7' }
      const view = {
        tabs: [
          { id: 'a', folder: '/work/first' },
          { id: 'b', folder: '/work/second' }
        ],
        share: { asking: { ...asking, ...more }, trust: { password: true } }
      }
      return renderToStaticMarkup(createElement(Allow, { view: view as unknown as View }))
    }
    expect(shown({ relay: true })).toMatch(/second<\/b>.*through the relay/)
    expect(shown({ relay: false })).toMatch(/second<\/b>.*on your network, from 10\.0\.0\.7/)
    expect(shown({ phone: true, again: true })).toContain('A phone you allowed before')
  })
})
