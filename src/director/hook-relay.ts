// A chat in Ubuntu passes its hooks through the program's own owner (config/agent-map/host/
// relay_linux.go): the owner writes `{"call":{"id","args"}}` on its error output and gets
// `{"reply":{"id","ok","result","error"}}` back on its input. Before, every hook started the
// Windows helper, and Windows checked each of those starts: a busy processor while answers stream.
import type { Writable } from 'node:stream'
import type { OnDelivery } from './news'
import { agentJson, untagged } from './quoted'

export type Execute = (
  args: string[],
  caller: string | undefined,
  delivered: OnDelivery
) => Promise<unknown>

let execute: Execute | undefined
/** The same handler the app's socket uses (main.ts). */
export function setRelayHandler(handler: Execute | undefined) {
  execute = handler
}

const PREFIX = '{"call":'
/**
 * One line from a program's owner. True when it was a call: it is answered with `write` and must
 * not be read as anything else (it can carry the person's prompt, so it is never logged).
 */
export function relayLine(
  line: string,
  token: string,
  write: (text: string, sent: (ok: boolean) => void) => void,
  handler: Execute | undefined = execute
): boolean {
  if (!line.startsWith(PREFIX)) {
    return false
  }
  let id: unknown
  let args: unknown
  try {
    ;({ id, args } = JSON.parse(line).call ?? {})
  } catch {
    return true
  }
  if (!Number.isSafeInteger(id) || (id as number) < 1) {
    return true
  }
  const receipts: ((sent: boolean) => void)[] = []
  const answer = (reply: Record<string, unknown>, result?: unknown) =>
    write(`${agentJson({ reply: { id, ...reply } })}\n`, (ok) => {
      for (const done of receipts.splice(0)) {
        done(ok && !!result)
      }
    })
  void Promise.resolve()
    .then(() => {
      if (!Array.isArray(args) || !args.every((x) => typeof x === 'string') || !args.length) {
        throw new Error('Invalid arguments')
      }
      if (!handler) {
        throw new Error('Session ended.')
      }
      return handler(args, token, (done) => receipts.push(done))
    })
    .then(
      (result) => answer({ ok: true, result }, result),
      (error) => answer({ ok: false, error: untagged(String(error)) })
    )
  return true
}

/** A hook of a chat in Ubuntu, through its owner: answered on the owner's input. */
export const relayedHook = (line: string, token: string, input: Writable, closed: boolean) =>
  relayLine(line, token, (text, sent) => {
    if (closed || input.destroyed) {
      return sent(false)
    }
    input.write(text, (error) => sent(!error))
  })
