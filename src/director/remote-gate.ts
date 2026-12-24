import type { Command } from './shared'
import { product } from './channel'
import { RELAY } from './remote-state'
import { askWindows, firewallApplies, judge, readFirewall } from './remote-firewall'

export type FirewallNote = {
  address: string
  /** private: "Allow it" can open it. other: Windows treats that network as public. */
  network: 'private' | 'other'
  blockRule: boolean
  /** Windows was asked and the answer was no. */
  declined?: boolean
}
/**
 * Before a link is handed out on Windows: if the firewall keeps other computers from this
 * program at the chosen address, the share waits and the panel says so. "This computer only"
 * and the way through a relay need no rule and are never checked. A firewall that cannot be read does not hold a share back.
 */
export function firewallGate(audit: (line: string) => void, exe = process.execPath) {
  let held: { run: string; command: Command; note: FirewallNote } | undefined
  async function look(address: string) {
    try {
      const verdict = judge(await readFirewall(exe), address)
      audit(
        `remote: Windows Firewall for ${address}: ${verdict.state}${verdict.state === 'blocked' ? `, ${verdict.network} network${verdict.blockRule ? ', a block rule for this program' : ', no rule for this program'}` : ''}`
      )
      return verdict
    } catch (error) {
      audit(`remote: Windows Firewall could not be read: ${String(error).slice(0, 200)}`)
      return { state: 'open' as const }
    }
  }
  return {
    note: (run: string) => (held?.run === run ? held.note : undefined),
    /** True when the share must wait: the panel then shows why. */
    async holds(run: string, c: Command) {
      const address = c.text ?? ''
      held = undefined
      if (!firewallApplies() || c.anyway || address.startsWith('127.') || address === RELAY) {
        return false
      }
      const verdict = await look(address)
      if (verdict.state === 'blocked') {
        const { network, blockRule } = verdict
        held = { run, command: c, note: { address, network, blockRule } }
      }
      return !!held
    },
    /** "Allow it": Windows asks; then the firewall is read again. Returns the share to start, if it is open now. */
    async allow(run: string) {
      const waiting = held?.run === run ? held : undefined
      if (!waiting) {
        return
      }
      const granted = await askWindows(exe, product)
      audit(`remote: Windows was asked to allow this program: ${granted ? 'done' : 'declined'}`)
      const verdict = await look(waiting.note.address)
      if (verdict.state === 'open') {
        held = undefined
        return waiting.command
      }
      const { network, blockRule } = verdict
      waiting.note = { address: waiting.note.address, network, blockRule, declined: !granted }
      return undefined
    }
  }
}
