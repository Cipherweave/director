// What the relay and Director's own side of it (src/director/relay-line.ts) agree on.
/** One message carries at most this many bytes. */
export const BLOCK = 65536
/** So much may be on its way to one side before that side says it took it: the relay never holds more. */
export const WINDOW = 1048576
/** A side says what it took in steps no smaller than this, so that saying it costs next to nothing. */
export const STEP = WINDOW / 4
/** What a block counts: many tiny ones are not cheaper than a few big ones. */
export const weigh = (size: number) => size + 1024

/** The home computer signs this and nothing else: fixed words, this relay, this room, a fresh number. */
export const proofText = (relay: string, room: string, nonce: string) =>
  new TextEncoder().encode(`director-relay-1\n${relay}\n${room}\n${nonce}`)

export const CLOSE = {
  /** Broke a rule of this file. */
  rule: 4400,
  /** Could not prove that the room is its own. */
  proof: 4401,
  /** The other side is gone. */
  gone: 4408,
  /** The same home computer connected anew. */
  replaced: 4409,
  /** Too many callers, or it stood idle. */
  room: 4429
} as const
