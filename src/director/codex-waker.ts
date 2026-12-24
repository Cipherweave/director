// A resting Codex chat in a terminal is woken by Codex's own command: `codex queue` puts a message
// in line for a session, and the program takes it itself. Nothing is typed into its terminal. That
// the message arrived is seen in its saved chat, like everything else (receipts.ts).
import { launchProgram } from './runtime'
import { isParent, pendingFor, rests } from './wake-idle'
import type { Chat, View } from './shared'

export type Queue = (folder: string, thread: string, text: string) => Promise<void>

/** Over when the command ended. Its input stays open: closing it would end the command early. */
export const queueMessage: Queue = (folder, thread, text) =>
  new Promise((resolve, reject) => {
    const child = launchProgram(
      folder,
      'codex',
      ['queue', '--thread', thread, `--message=${text}`],
      'list'
    )
    child.stdout.resume()
    // The terminal owner itself ends with 1 after every command; it says how the command ended.
    let said = ''
    child.stderr.on('data', (d) => (said = (said + d).slice(-4000)))
    const done = (code: number | null) => code === 0 || /^helper: program exit \(0\)$/m.test(said)
    child.stdin.on('error', () => undefined)
    child.on('error', reject)
    child.on('close', (code) =>
      done(code) ? resolve() : reject(new Error(`codex queue ended with ${code ?? 'a signal'}`))
    )
  })

/** After a failed start: this long, then twice as long each time. */
const PAUSE = 10000
const LONGEST = 600000

export function codexWaker(
  view: View,
  running: (id: string) => boolean,
  update: () => void,
  queue: Queue = queueMessage
) {
  const sending = new Set<string>()
  const failed = new Map<string, { tries: number; next: number }>()
  const wakes = (n: Chat, now: number) =>
    n.agent === 'codex' &&
    !!n.interactive &&
    !n.observed &&
    !n.helper &&
    !!n.completedTurn &&
    !!n.conversation &&
    running(n.id) &&
    !sending.has(n.id) &&
    now >= (failed.get(n.id)?.next ?? 0) &&
    rests(n, now) &&
    isParent(view.board, n)
  return async (now: number) => {
    for (const n of view.board.nodes.slice()) {
      if (!wakes(n, now)) {
        continue
      }
      const pending = pendingFor(view.board, n, now)
      if (!pending) {
        continue
      }
      sending.add(n.id)
      try {
        await queue(n.folder || view.folder, n.conversation!, pending.text)
        // Handed to Codex; read only once its chat shows it, and sent again if it never does.
        pending.sent()
        failed.delete(n.id)
        update()
      } catch (error) {
        // It stays waiting. Said once; tried again after a pause that grows.
        const tries = (failed.get(n.id)?.tries ?? 0) + 1
        failed.set(n.id, { tries, next: now + Math.min(PAUSE * 2 ** (tries - 1), LONGEST) })
        if (tries === 1) {
          console.warn(`Could not wake ${n.name}, trying again later:`, String(error))
        }
      } finally {
        sending.delete(n.id)
      }
    }
  }
}
