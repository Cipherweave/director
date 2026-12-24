import { createHash, randomBytes } from 'node:crypto'
import { EventEmitter } from 'node:events'
import { readFileSync } from 'node:fs'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { join } from 'node:path'
import type { Line } from './remote-admit'
import { FRAME, b64 } from './remote-wire'

/**
 * A phone's connection, shaped like the socket of a computer: what the host says is one long
 * answer, what the phone says comes as posts. Phones get no WebSocket because iPhones refuse
 * one to a computer whose certificate they do not know, also after the person accepted it.
 */
class PhoneLine extends EventEmitter implements Line {
  readonly OPEN = 1
  readyState = 1
  constructor(private readonly res: ServerResponse) {
    super()
    res.on('close', () => {
      this.readyState = 3
      this.emit('close')
    })
    res.on('error', () => this.terminate())
  }
  get bufferedAmount() {
    return this.res.writableLength
  }
  send(text: string | Uint8Array) {
    if (this.readyState === 1) {
      this.res.write(`${text}\n`)
    }
  }
  close() {
    this.readyState = 2
    this.res.end()
  }
  terminate() {
    this.readyState = 3
    this.res.destroy()
  }
}
const SAFE = {
  'cache-control': 'no-store',
  'referrer-policy': 'no-referrer',
  'x-content-type-options': 'nosniff'
}
/** The page is one file: nothing else is ever fetched, and no script but its own can run in it. */
function phonePage(folder = join(__dirname, 'phone')) {
  const script = readFileSync(join(folder, 'phone.js'), 'utf8').replaceAll('</script', '<\\/script')
  const style = readFileSync(join(folder, 'phone.css'), 'utf8')
  const hash = createHash('sha256').update(script).digest('base64')
  const html = `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Director</title><meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover,interactive-widget=resizes-content"><meta name="color-scheme" content="light dark"><style>${style}</style></head><body><div id="root"></div><script>${script}</script></body></html>`
  const csp = `default-src 'none'; script-src 'sha256-${hash}'; style-src 'unsafe-inline'; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'`
  return { html, csp }
}
type Door<S> = {
  /** The share at this path, if phones were let in to it. */
  find: (path: string) => S | undefined
  full: () => boolean
  connect: (line: Line, share: S, ip: string) => void
  audit: (line: string) => void
  /** Where the page was built to; beside this program unless a test says otherwise. */
  folder?: string
}
/** Answers a phone: the page, its line and its posts. False for anything else: that gets a 404. */
export function phoneDoor<S>(door: Door<S>) {
  const lines = new Map<string, { line: PhoneLine; share: S }>()
  let page: ReturnType<typeof phonePage> | undefined
  function post(req: IncomingMessage, res: ServerResponse, line: PhoneLine) {
    const parts: Buffer[] = []
    let size = 0
    req.on('data', (part: Buffer) => {
      size += part.length
      if (size > FRAME) {
        line.terminate()
        req.destroy()
      } else {
        parts.push(part)
      }
    })
    req.on('end', () => {
      res.writeHead(204, SAFE).end()
      if (line.readyState === 1) {
        line.emit('message', Buffer.concat(parts), false)
      }
    })
  }
  return (req: IncomingMessage, res: ServerResponse) => {
    const m = /^\/([\w-]{12})(?:(\/line)(?:\/([\w-]{32}))?)?$/.exec(req.url ?? '')
    const share = m && door.find(m[1])
    if (!share) {
      return false
    }
    if (!m[2] && req.method === 'GET') {
      try {
        page ??= phonePage(door.folder)
      } catch (error) {
        door.audit(`remote: the phone page could not be read: ${String(error)}`)
        return false
      }
      res.writeHead(200, {
        ...SAFE,
        'content-type': 'text/html; charset=utf-8',
        'content-security-policy': page.csp
      })
      res.end(page.html)
      return true
    }
    // Only the page itself may go further: another site cannot set this header or this origin.
    const origin = req.headers.origin
    if (
      !m[2] ||
      req.headers['x-director'] !== 'phone' ||
      (origin !== undefined && origin !== `https://${req.headers.host}`)
    ) {
      return false
    }
    if (!m[3] && req.method === 'GET' && !door.full()) {
      const line = new PhoneLine(res)
      const id = b64(randomBytes(24))
      lines.set(id, { line, share })
      line.on('close', () => lines.delete(id))
      req.socket.setTimeout(0)
      res.writeHead(200, { ...SAFE, 'content-type': 'application/x-ndjson' })
      // Padded: some browsers hold back the first kilobyte of an answer.
      line.send(JSON.stringify({ t: 'line', id, pad: ' '.repeat(2048) }))
      door.connect(line, share, req.socket.remoteAddress ?? '')
      return true
    }
    const known = lines.get(m[3] ?? '')
    if (req.method !== 'POST' || known?.share !== share) {
      return false
    }
    post(req, res, known.line)
    return true
  }
}
