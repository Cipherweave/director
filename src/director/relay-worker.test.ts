// The relay as it stands at Cloudflare, on a stand-in for their runtime: its object is thrown away
// and made anew before every single event, as after a sleep. What the real one does is not shown here.
import { beforeEach, expect, it, vi } from 'vitest'
import { createHash, generateKeyPairSync, sign } from 'node:crypto'
import { proofText } from '../../cloud/apps/director-relay/src/protocol'
import { b64, publicText } from './remote-wire'

vi.mock('cloudflare:workers', () => ({
  DurableObject: class {
    constructor(readonly ctx: unknown) {}
  }
}))
type Worker = {
  default: {
    fetch: (request: unknown, env: unknown) => Promise<{ status: number; webSocket?: End }>
  }
  Room: new (
    ctx: unknown,
    env: unknown
  ) => {
    fetch: (r: unknown) => Promise<unknown>
    webSocketMessage: (ws: End, data: unknown) => Promise<void>
    webSocketClose: (ws: End) => void
  }
}
// By name, so that its types (Cloudflare's) stay out of Director's own check.
const file = '../../cloud/apps/director-relay/src/worker'
const { default: worker, Room } = (await import(/* @vite-ignore */ file)) as Worker

class End {
  got: (string | Uint8Array)[] = []
  other!: End
  kept: unknown = null
  closed = 0
  tags: string[] = []
  send(data: string | Uint8Array) {
    if (this.closed) {
      throw new Error('closed')
    }
    this.other.got.push(data)
  }
  close(code: number) {
    this.closed ||= code
  }
  // What hangs on a socket goes with it, and it must be something that can be copied.
  serializeAttachment(value: unknown) {
    expect(JSON.stringify(value).length).toBeLessThan(16000)
    this.kept = structuredClone(value)
  }
  deserializeAttachment() {
    return structuredClone(this.kept)
  }
}
class Pair {
  0 = new End()
  1 = new End()
  constructor() {
    this[0].other = this[1]
    this[1].other = this[0]
  }
}
/** Node's own refuses the status 101. */
class Answer {
  status: number
  webSocket?: End
  constructor(_body: null, init: { status: number; webSocket?: End }) {
    this.status = init.status
    this.webSocket = init.webSocket
  }
}
vi.stubGlobal('WebSocketPair', Pair)
vi.stubGlobal('Response', Answer)

let rooms: Map<string, End[]>
let refused: boolean
let asked: string[]
beforeEach(() => {
  rooms = new Map()
  refused = false
  asked = []
})
/** The object of a room, just woken: it knows nothing but its sockets. */
const woken = (sockets: End[]) =>
  new Room(
    {
      getWebSockets: () => sockets.filter((s) => !s.closed),
      getTags: (ws: End) => ws.tags,
      acceptWebSocket(ws: End, tags: string[]) {
        ws.tags = tags
        sockets.push(ws)
      }
    },
    {}
  )
const env = {
  CALLS: { limit: async ({ key }: { key: string }) => (asked.push(key), { success: !refused }) },
  ROOMS: {
    idFromName: (name: string) => name,
    get: (name: string) => ({
      fetch(request: unknown) {
        const sockets = rooms.get(name) ?? []
        rooms.set(name, sockets)
        return woken(sockets).fetch(request)
      }
    })
  }
}
let address = 0
const call = (path: string, headers = {}) =>
  worker.fetch(
    {
      url: `https://relay.example.org${path}`,
      headers: new Headers({
        upgrade: 'websocket',
        'cf-connecting-ip': `10.0.${address++}.1`,
        ...headers
      })
    },
    env
  )
const { privateKey: key } = generateKeyPairSync('ec', { namedCurve: 'secp384r1' })
const room = b64(
  createHash('sha256')
    .update(Buffer.from(publicText(key), 'base64url'))
    .digest()
)
/** Something one side says arrives at the object, which has slept since the last word. */
const say = (end: End, data: string | Uint8Array) =>
  woken(rooms.get(room)!).webSocketMessage(end.other, data)
const words = (end: End) => end.got.map((d) => JSON.parse(d as string))
async function home(relay = 'relay.example.org') {
  const { webSocket } = await call(`/${room}/home`)
  const { nonce } = words(webSocket!)[0]
  const proof = sign('sha384', proofText(relay, room, nonce), { key, dsaEncoding: 'ieee-p1363' })
  await say(webSocket!, JSON.stringify({ t: 'home', key: publicText(key), proof: b64(proof) }))
  return webSocket!
}

it('pairs a guest with the home computer and passes bytes on, asleep before each step', async () => {
  expect((await call(`/${room}/guest`)).status).toBe(404)
  const h = await home()
  expect(words(h).at(-1)).toEqual({ t: 'open' })
  const { webSocket: guest } = await call(`/${room}/guest`)
  const { ticket, from } = words(h).at(-1)
  expect(from).toMatch(/^10\.0\./)
  const { webSocket: data } = await call(`/${room}/take/${ticket}`)
  expect([words(guest!), words(data!)]).toEqual([[{ t: 'go' }], [{ t: 'go' }]])
  expect((await call(`/${room}/take/${ticket}`)).status).toBe(404)
  await say(guest!, new Uint8Array([1, 2]))
  await say(data!, new Uint8Array([3]))
  expect(data!.got.at(-1)).toEqual(new Uint8Array([1, 2]))
  expect(guest!.got.at(-1)).toEqual(new Uint8Array([3]))
  // What each side has not taken yet is remembered through the sleep: 16 blocks fit, a 17th does not.
  const block = new Uint8Array(65536)
  for (let i = 0; i < 20 && !data!.other.closed; i++) {
    await say(guest!, block)
  }
  expect(data!.got.filter((d) => d.length === 65536)).toHaveLength(15)
  expect([guest!.other.closed, data!.other.closed]).toEqual([4400, 4400])
  expect(h.other.closed).toBe(0)
})
it('ends both ends of a line when one goes, also when nothing hangs on that socket any more', async () => {
  const h = await home()
  const { webSocket: guest } = await call(`/${room}/guest`)
  const { webSocket: data } = await call(`/${room}/take/${words(h).at(-1).ticket}`)
  const gone = guest!.other
  gone.kept = null
  gone.closed = 1006
  woken(rooms.get(room)!).webSocketClose(gone)
  expect(data!.other.closed).toBe(4408)
  expect(h.other.closed).toBe(0)
})
it('refuses a proof for another relay, a web page, plain requests and too many calls', async () => {
  const wrong = await home('other.example.org')
  expect(wrong.other.closed).toBe(4401)
  expect((await call(`/${room}/home`, { origin: 'https://example.org' })).status).toBe(404)
  expect((await call(`/${room}/home`, { upgrade: '' })).status).toBe(404)
  expect((await call('/')).status).toBe(404)
  refused = true
  expect((await call(`/${room}/guest`)).status).toBe(429)
  expect(asked.at(-1)).toMatch(/^guest 10\.0\.\d+\.1$/)
})
