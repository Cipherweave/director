// A chat in Ubuntu passes its calls through the program's own owner (config/agent-map/host/
// relay_linux.go): the owner writes `{"call":{"id","args"}}` on its error output. A command gets
// `{"reply":{"id","ok","result","error"}}` back on its input. What a hook saw has the id 0: it is only
// looked at, and nothing goes back.
import type { Writable } from 'node:stream'
import { agentJson, untagged } from './quoted'

export type Execute = (args: string[], caller: string | undefined) => Promise<unknown>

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
  write: (text: string) => void,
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
  if (id === 0) {
    if (Array.isArray(args) && args[0] === '--director-hook') {
      void handler?.(args, token).catch(() => undefined)
    }
    return true
  }
  if (!Number.isSafeInteger(id) || (id as number) < 1) {
    return true
  }
  const answer = (reply: Record<string, unknown>) =>
    write(`${agentJson({ reply: { id, ...reply } })}
`)
  void Promise.resolve()
    .then(() => {
      if (!Array.isArray(args) || !args.every((x) => typeof x === 'string') || !args.length) {
        throw new Error('Invalid arguments')
      }
      if (!handler) {
        throw new Error('Session ended.')
      }
      return handler(args, token)
    })
    .then(
      (result) => answer({ ok: true, result }),
      (error) => answer({ ok: false, error: untagged(String(error)) })
    )
  return true
}

/** A call of a chat in Ubuntu, through its owner. */
export const relayedHook = (line: string, token: string, input: Writable, closed: boolean) =>
  relayLine(line, token, (text) => {
    if (!closed && !input.destroyed) {
      input.write(text)
    }
  })
