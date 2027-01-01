import type { TerminalStart } from './terminal-grid'
import type { Command } from './shared'
import type { Update } from './window-changes'
export const bridge = (
  window as unknown as {
    director: {
      path: (file: File) => string
      fault: (kind: 'window error' | 'window rejection') => void
      /** What the window stored goes to the drive now, and nobody waits for it. */
      keep: () => void
      command: <T = void>(c: Command) => Promise<T>
      output: (cb: (id: string, text: string, start?: TerminalStart) => void) => () => void
      maximized: (cb: (value: boolean) => void) => () => void
      subscribe: (cb: (update: Update) => void) => () => void
    }
  }
).director
export const command = bridge.command
export function message(error: unknown) {
  const text = (error instanceof Error ? error.message : String(error))
    .replace(/^(?:(?:\w*Error|Error invoking remote method '[^']+'): *)+/, '')
    .split(/[\r\n]/)[0]
  if (!text || /\bE[A-Z]{3,}\b|^spawn |\bat Object\.|[{}]|[A-Z]:\\|\/\w+\//.test(text)) {
    return 'Could not complete this step, please try again.'
  }
  return text.replace(/\. ([A-Z])/g, (_, c: string) => `, ${c.toLowerCase()}`)
}
export function report(e: unknown) {
  window.dispatchEvent(new CustomEvent('failure', { detail: message(e) }))
}
export function send(action: string, id?: string, text?: string) {
  void command({ action, id, text }).catch(report)
}
