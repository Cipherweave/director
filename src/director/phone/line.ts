import type { PhoneView } from '../phone-view'
import { hello, linkCode, type Peer } from './keys'

export type LineState = {
  state: 'connecting' | 'waiting' | 'live' | 'lost' | 'ended'
  rights: 'view' | 'full'
  name: string
  reason?: string
  code?: string
}
type Events = {
  changed: (state: LineState) => void
  view: (view: PhoneView) => void
  /** The link is spent: it can go from the address bar. */
  spent: () => void
}
const waits = [1000, 2000, 4000, 8000]
const QUIET = 16000
type Said = {
  t: string
  v?: number
  id?: string
  nonce?: string
  again?: boolean
  name?: string
  rights?: LineState['rights']
  reason?: string
  view?: PhoneView
  n?: number
  ok?: boolean
  error?: string
}
type Reply = { done: () => void; fail: (e: Error) => void }

/** The phone's connection: one long answer to read, posts to speak. A break is mended by itself. */
export function phoneLine(base: string, peer: Peer, key: CryptoKeyPair, name: string, on: Events) {
  const info: LineState = { state: 'connecting', rights: 'view', name: '' }
  const head = { 'x-director': 'phone' }
  let current: AbortController | undefined
  let post = ''
  let secret = peer.secret
  let nonce = ''
  let tries = 0
  let count = 0
  let heard = 0
  let open: string | undefined
  let again: ReturnType<typeof setTimeout> | undefined
  let queue = Promise.resolve()
  const replies = new Map<number, Reply>()
  const set = (more: Partial<LineState>) => {
    Object.assign(info, more)
    on.changed({ ...info })
  }
  function drop() {
    const old = current
    current = undefined
    old?.abort()
    clearTimeout(again)
    for (const r of replies.values()) {
      r.fail(new Error('Connection lost. Check the chat before you send it again.'))
    }
    replies.clear()
  }
  function finish(reason: string) {
    drop()
    set({ state: 'ended', reason })
  }
  function lost(of?: AbortController) {
    if (info.state === 'ended' || (of && of !== current)) {
      return
    }
    drop()
    set({ state: 'lost' })
    again = setTimeout(start, waits[Math.min(tries++, waits.length - 1)])
  }
  /** One after the other: the host reads them in the order they were said. */
  function say(message: object) {
    const line = current
    const to = post
    queue = queue.then(async () => {
      if (line !== current) {
        return
      }
      try {
        const answer = await fetch(to, {
          method: 'POST',
          headers: head,
          body: JSON.stringify(message),
          signal: line?.signal
        })
        if (!answer.ok) {
          lost(line)
        }
      } catch {
        lost(line)
      }
    })
  }
  async function receive(m: Said) {
    heard = Date.now()
    if (m.t === 'line') {
      post = `${base}/line/${m.id}`
    } else if (m.t === 'nonce') {
      if (m.v !== 3) {
        return finish('Open the link on the computer again.')
      }
      nonce = String(m.nonce)
      say(await hello(key, { ...peer, secret }, nonce, name))
    } else if (m.t === 'wait') {
      on.spent()
      // Allowed before, and asked again: its link is long spent.
      const code = await linkCode({ ...peer, secret: m.again ? nonce : secret })
      set({ state: 'waiting', code })
    } else if (m.t === 'welcome') {
      secret = undefined
      tries = 0
      on.spent()
      set({ state: 'live', name: String(m.name), rights: m.rights, code: undefined })
      say({ t: 'open', id: open })
    } else if (m.t === 'refused' || m.t === 'bye') {
      on.spent()
      finish(String(m.reason))
    } else if (m.t === 'rights') {
      set({ rights: m.rights })
    } else if (m.t === 'view') {
      if (m.view) {
        on.view(m.view)
      }
    } else if (m.t === 'reply') {
      const r = replies.get(m.n ?? 0)
      replies.delete(m.n ?? 0)
      if (m.ok) {
        r?.done()
      } else {
        r?.fail(new Error(String(m.error)))
      }
    }
  }
  async function start() {
    clearTimeout(again)
    const line = (current = new AbortController())
    heard = Date.now()
    try {
      const answer = await fetch(`${base}/line`, {
        headers: head,
        signal: line.signal,
        cache: 'no-store'
      })
      if (answer.status === 404) {
        return finish('Sharing is off on the computer.')
      }
      const reader = answer.body!.getReader()
      const decoder = new TextDecoder()
      let text = ''
      for (;;) {
        const { done, value } = await reader.read()
        if (done || line !== current) {
          break
        }
        text += decoder.decode(value, { stream: true })
        const whole = text.split('\n')
        text = whole.pop()!
        for (const one of whole) {
          await receive(JSON.parse(one))
        }
      }
    } catch {
      // A break of any kind: the line is made anew below.
    }
    lost(line)
  }
  const beat = setInterval(() => {
    if (!current) {
      return
    }
    if (Date.now() - heard > QUIET && info.state !== 'waiting') {
      lost(current)
    } else if (info.state === 'live') {
      say({ t: 'ping', n: ++count })
    }
  }, 5000)
  void start()
  return {
    open(id?: string) {
      open = id
      if (info.state === 'live') {
        say({ t: 'open', id })
      }
    },
    send(id: string, text: string) {
      if (info.state !== 'live') {
        return Promise.reject(new Error('Not connected. Try again in a moment.'))
      }
      const n = ++count
      return new Promise<void>((done, fail) => {
        replies.set(n, { done, fail })
        say({ t: 'cmd', n, c: { action: 'send', id, text } })
      })
    },
    /** The phone was woken or got its network back: no need to wait for the next try. */
    wake() {
      const stale = info.state === 'live' && Date.now() - heard > 6000
      if (info.state === 'lost' || stale) {
        tries = 0
        drop()
        if (stale) {
          set({ state: 'lost' })
        }
        void start()
      }
    },
    close() {
      clearInterval(beat)
      info.state = 'ended'
      drop()
    }
  }
}
