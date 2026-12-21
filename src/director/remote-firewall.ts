import { execFile } from 'node:child_process'
import { copyFileSync, existsSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

/**
 * Windows Firewall, as far as sharing needs it. It is only read here; the one change the app can
 * ask for (allowing this program on private networks) happens in Windows' own permission prompt,
 * after the person pressed the button for it.
 */
export type Firewall = {
  profiles: { name: string; enabled: string; inbound: string }[]
  networks: { index: number; category: string }[]
  addresses: { address: string; index: number }[]
  rules: {
    enabled: string
    direction: string
    action: string
    profile: string
    protocol: string
    port: string
  }[]
}
export type Verdict =
  | { state: 'open' }
  /** private: a rule for private networks would open it. other: a public or domain network. */
  | { state: 'blocked'; network: 'private' | 'other'; blockRule: boolean }
const list = <T>(v: T[] | T | undefined | null): T[] => (Array.isArray(v) ? v : v ? [v] : [])
/** Can another computer reach this program at this address, by the rules Windows holds for it? */
export function judge(f: Firewall, address: string): Verdict {
  if (address.startsWith('127.')) {
    return { state: 'open' }
  }
  const card = list(f.addresses).find((a) => a.address === address)
  // A network Windows could not identify (a virtual switch, for one) counts as public.
  const category = list(f.networks).find((n) => n.index === card?.index)?.category ?? 'Public'
  const name = category === 'DomainAuthenticated' ? 'Domain' : category
  const profile = list(f.profiles).find((p) => p.name === name)
  if (profile && profile.enabled !== 'True') {
    return { state: 'open' }
  }
  const mine = list(f.rules).filter(
    (r) =>
      r.enabled === 'True' &&
      r.direction === 'Inbound' &&
      (r.profile === 'Any' || r.profile.split(/,\s*/).includes(name)) &&
      ['TCP', 'Any', '6'].includes(r.protocol) &&
      r.port === 'Any'
  )
  // A block rule wins over an allow rule, as it does in Windows.
  const blockRule = mine.some((r) => r.action === 'Block')
  if (!blockRule && (mine.some((r) => r.action === 'Allow') || profile?.inbound === 'Allow')) {
    return { state: 'open' }
  }
  return { state: 'blocked', network: name === 'Private' ? 'private' : 'other', blockRule }
}
const quote = (text: string) => `'${text.replaceAll("'", "''")}'`
const READ = `$ErrorActionPreference='Stop';$ProgressPreference='SilentlyContinue'
$rules=@(Get-NetFirewallApplicationFilter -PolicyStore ActiveStore -Program $exe -ErrorAction SilentlyContinue | ForEach-Object { $r=$_ | Get-NetFirewallRule -PolicyStore ActiveStore; $p=$r | Get-NetFirewallPortFilter -PolicyStore ActiveStore; [pscustomobject]@{enabled="$($r.Enabled)";direction="$($r.Direction)";action="$($r.Action)";profile="$($r.Profile)";protocol="$($p.Protocol)";port="$($p.LocalPort)"} })
[pscustomobject]@{
 profiles=@(Get-NetFirewallProfile -PolicyStore ActiveStore | ForEach-Object {[pscustomobject]@{name="$($_.Name)";enabled="$($_.Enabled)";inbound="$($_.DefaultInboundAction)"}})
 networks=@(Get-NetConnectionProfile | ForEach-Object {[pscustomobject]@{index=[int]$_.InterfaceIndex;category="$($_.NetworkCategory)"}})
 addresses=@(Get-NetIPAddress -AddressFamily IPv4 | ForEach-Object {[pscustomobject]@{address="$($_.IPAddress)";index=[int]$_.InterfaceIndex}})
 rules=$rules
} | ConvertTo-Json -Depth 4 -Compress`
/** What is asked of Windows to read the rules: nothing in it changes anything. */
export const readScript = (exe: string) => `$exe=${quote(exe)}\n${READ}`
/**
 * What runs with Windows' permission after "Allow it": one inbound rule that allows this program,
 * on private networks only, and the block rules Windows itself made for this program on private
 * networks are switched off. No other program, no other kind of network, the firewall stays on.
 */
export function allowScript(exe: string, product: string) {
  const id = `director-remote-${product.toLowerCase().replace(/[^a-z0-9]+/g, '-')}`
  return `$ErrorActionPreference='Stop';$ProgressPreference='SilentlyContinue'
$exe=${quote(exe)}
Get-NetFirewallApplicationFilter -Program $exe -ErrorAction SilentlyContinue | Get-NetFirewallRule | Where-Object { "$($_.Direction)" -eq 'Inbound' -and "$($_.Action)" -eq 'Block' -and "$($_.Enabled)" -eq 'True' -and ("$($_.Profile)" -eq 'Any' -or "$($_.Profile)" -match 'Private') } | Disable-NetFirewallRule
if (!(Get-NetFirewallRule -Name ${quote(id)} -ErrorAction SilentlyContinue)) {
  New-NetFirewallRule -Name ${quote(id)} -DisplayName ${quote(`${product} (remote control)`)} -Direction Inbound -Action Allow -Program $exe -Protocol TCP -Profile Private | Out-Null
}`
}
const encoded = (script: string) => Buffer.from(script, 'utf16le').toString('base64')
const shell = () =>
  join(process.env.SystemRoot ?? 'C:\\Windows', 'System32/WindowsPowerShell/v1.0/powershell.exe')
function run(args: string[], ms: number) {
  return new Promise<string>((done, fail) =>
    execFile(shell(), args, { timeout: ms, windowsHide: true }, (error, out) =>
      error ? fail(error) : done(String(out))
    )
  )
}
const plain = ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass']
/** A recorded firewall, for tests: the file is read instead of asking Windows. */
const recorded = () => process.env.APP_FIREWALL_FIXTURE
export const firewallApplies = () => process.platform === 'win32' || !!recorded()
export async function readFirewall(exe: string): Promise<Firewall> {
  const file = recorded()
  const text = file
    ? readFileSync(file, 'utf8')
    : await run([...plain, '-EncodedCommand', encoded(readScript(exe))], 20000)
  return JSON.parse(text.slice(text.indexOf('{')))
}
/** Windows asks the person; true when the change was made. Declining changes nothing. */
export async function askWindows(exe: string, product: string) {
  const script = allowScript(exe, product)
  const file = recorded()
  if (file) {
    // The test's stand-in for the prompt: what would have run is kept, and a prepared "after" is the yes.
    writeFileSync(`${file}.asked`, script)
    if (!existsSync(`${file}.after`)) {
      return false
    }
    copyFileSync(`${file}.after`, file)
    return true
  }
  const ask = `try { $p=Start-Process -FilePath ${quote(shell())} -Verb RunAs -WindowStyle Hidden -Wait -PassThru -ArgumentList '-NoProfile','-NonInteractive','-ExecutionPolicy','Bypass','-EncodedCommand',${quote(encoded(script))}; exit $p.ExitCode } catch { exit 77 }`
  try {
    await run([...plain, '-EncodedCommand', encoded(ask)], 180000)
    return true
  } catch {
    return false
  }
}
