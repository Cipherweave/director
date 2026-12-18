import type { View, Command } from './shared'
export const bridge = (
  window as unknown as {
    director: {
      command: <T = void>(c: Command) => Promise<T>
      maximized: (cb: (value: boolean) => void) => () => void
      subscribe: (cb: (v: View) => void) => () => void
    }
  }
).director
export const command = bridge.command
export function send(action: string, id?: string, text?: string) {
  void command({ action, id, text }).catch((e) =>
    window.dispatchEvent(new CustomEvent('failure', { detail: String(e) }))
  )
}
