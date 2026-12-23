import type { signal } from './hook-channel'

/** What a hook was answered; a waiter's answer and a forwarded one carry none. */
export const outputOf = (answer: Awaited<ReturnType<typeof signal>>) =>
  answer && typeof answer === 'object' && 'hookSpecificOutput' in answer
    ? answer.hookSpecificOutput
    : undefined
