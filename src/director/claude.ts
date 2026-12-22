import type { Frame } from './frame'
import type { Event } from './provider'
import { toolStart } from './activity'
import { observe } from './usage'

function failure(f: Frame) {
  const reason = typeof f.result === 'string' ? f.result : f.error?.message || ''
  if (/effort|reasoning/i.test(reason)) {
    return 'The model rejected this effort.'
  }
  if (/model|not.found/i.test(reason)) {
    return 'The selected model is unavailable.'
  }
  if (/auth|login|sign.in/i.test(reason)) {
    return 'Sign in to Claude.'
  }
  if (/permission|denied/i.test(reason)) {
    return 'Claude could not read the handover.'
  }
  return 'Claude did not complete the request.'
}
export function claudeFrame(
  f: Frame,
  receive: (event: Event) => void,
  send: (data: unknown) => void
) {
  if (f.type === 'rate_limit_event') {
    observe('claude', f)
  }
  if (
    f.type === 'stream_event' &&
    f.event?.type === 'content_block_delta' &&
    f.event.delta?.type === 'text_delta'
  ) {
    receive({ delta: f.event.delta.text })
  }
  if (f.type === 'user') {
    for (const part of f.message?.content ?? []) {
      if (part.type === 'tool_result' && part.tool_use_id) {
        receive({ finished: part.tool_use_id, failed: part.is_error })
      }
    }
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
        receive(toolStart(part.name ?? 'tool', part.input, part.id))
      }
    }
  }
  if (f.type === 'result') {
    receive(
      f.is_error
        ? { failure: failure(f) }
        : { done: true, ended: { answer: typeof f.result === 'string' ? f.result : undefined } }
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
