// A connected computer gets the view as the window does: whole once, then only what changed.
import { promisify } from 'node:util'
import { gunzipSync, gzip } from 'node:zlib'
import type { Conn, Share } from './remote-admit'
import type { View } from './shared'
import { windowFeed, windowState, type Update } from './window-changes'

const pack = promisify(gzip)
/** Anything longer goes packed, as bytes; everything else as text like all other messages. */
const LONG = 65536
/** While so much is still on its way to it, a computer gets nothing new: later it gets it all in one. */
const BEHIND = 1048576

/** Tells one computer what it does not know yet of the shared view. */
export function tellView(share: Share, c: Conn) {
  if (c.phone || !c.live || !share.view || c.telling) {
    return
  }
  const later = () => {
    c.telling = true
    setTimeout(() => {
      c.telling = false
      tellView(share, c)
    }, 200).unref()
  }
  if (c.ws.bufferedAmount > BEHIND) {
    return later()
  }
  c.feed ??= windowFeed(
    (update) => {
      const text = JSON.stringify({ t: 'view', ...update })
      if (text.length < LONG) {
        return c.ws.send(text)
      }
      // Packed beside the program's other work; what changes meanwhile waits, so the order stays.
      c.telling = true
      pack(text).then(
        (bytes) => {
          c.telling = false
          if (c.live && c.ws.readyState === c.ws.OPEN) {
            c.ws.send(bytes)
            tellView(share, c)
          } else {
            // It is asked for the password again: after that it begins anew.
            c.feed?.again()
          }
        },
        () => c.ws.terminate()
      )
    },
    // While something is on its way this waits: whoever tells next then compares everything.
    () => tellView(share, c)
  )
  c.feed.tell(share.view)
}
/**
 * What another computer sent, as text: how many values it holds. Tiny ones take many times their size
 * in memory, and deep ones the program's stack, so it is counted before anything is made of it.
 */
export function valuesIn(json: Uint8Array) {
  const bytes = Buffer.from(json.buffer, json.byteOffset, json.byteLength)
  let values = 0,
    depth = 0
  for (let i = 0; i < bytes.length; i++) {
    const c = bytes[i]
    if (c === QUOTE) {
      let end = i
      let escaped = true
      while (escaped) {
        end = bytes.indexOf(QUOTE, end + 1)
        if (end < 0) {
          throw new Error('Not a message.')
        }
        let before = end
        while (bytes[before - 1] === BACKSLASH) {
          before--
        }
        escaped = (end - before) % 2 === 1
      }
      i = end
      values++
    } else if (c === 0x5b || c === 0x7b) {
      values++
      depth++
    } else if (c === 0x5d || c === 0x7d) {
      depth--
    } else if (c === 0x2c) {
      values++
    }
    if (values > VALUES || depth > DEEP) {
      throw new Error('Too much for one message.')
    }
  }
  return values
}
const QUOTE = 0x22
const BACKSLASH = 0x5c
const DEEP = 200
/** Several times what the board of 11,774 agents holds. */
export const VALUES = 5000000

/** The other end: puts the view together again. `lost`: a part is missing, only a new connection helps. */
export function remoteView(show: (view: View) => void, lost: () => void) {
  const state = windowState(
    (view) => {
      if (!view.board) {
        throw new Error('Not a view.')
      }
      show(view)
    },
    () => Promise.resolve(lost())
  )
  return (message: unknown) => state.take(message as Update)
}
/** The largest view, unpacked: twice a made-up board of 11,774 agents with long chats. */
export const LARGEST = 128 * 1048576
export const unpackView = (bytes: Uint8Array) => gunzipSync(bytes, { maxOutputLength: LARGEST })
