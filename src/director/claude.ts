import type { Frame } from './frame'
import type { Event } from './provider'
import { activity } from './activity'
import { observe } from './usage'

export function claudeFrame(
  f: Frame,
  receive: (event: Event) => void,
  send: (data: unknown) => void
) {
  if (f.type === 'rate_limit_event') {
    observe('claude', f)
  }
  if (f.type === 'assistant') {
    for (const part of f.message?.content ?? []) {
      if (part.type === 'text' && part.text) {
        receive({
          say: part.text,
          model: f.message?.model
        })
      }
      if (part.type === 'tool_use') {
        receive(activity(part.name ?? 'tool', part.input))
      }
    }
  }
  if (f.type === 'result') {
    receive(
      f.is_error
        ? { failure: 'Claude could not finish. Check sign in and permissions in the terminal.' }
        : { done: true }
    )
  }
  if (f.type === 'control_request') {
    const request = f.request
    if (request?.subtype !== 'can_use_tool') {
      send({
        type: 'control_response',
        response: { subtype: 'error', request_id: f.request_id, error: 'Unsupported request' }
      })
      return
    }
    receive({
      question: `Allow ${request.tool_name}? ${JSON.stringify(request.input)}`,
      answer: (ok) =>
        send({
          type: 'control_response',
          response: {
            subtype: 'success',
            request_id: f.request_id,
            response: ok
              ? { behavior: 'allow', updatedInput: request.input }
              : { behavior: 'deny', message: 'Declined by user' }
          }
        })
    })
  }
}
