import { failure } from './signals'

export function sendQueue<T extends unknown[]>(
  send: (...args: T) => Promise<void>,
  receive: (event: { failure: string }) => void,
  closed: () => boolean
) {
  let pending = Promise.resolve()
  return (...args: T) => {
    pending = pending
      .then(() => send(...args))
      .catch((error: unknown) => {
        failure('send attachment', error, 'send-queue', !closed())
        if (!closed()) {
          receive({ failure: 'Could not send the message. Check its attachments and try again.' })
        }
      })
    return pending
  }
}
