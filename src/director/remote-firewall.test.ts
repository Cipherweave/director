import { describe, expect, it, vi, afterEach } from 'vitest'
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

vi.mock('./channel', () => ({ product: 'Director Dev' }))
import { allowScript, judge, readScript, type Firewall } from './remote-firewall'
import { firewallGate } from './remote-gate'

// What a real Windows 11 answered for a program it had put its own block rules on (the security
// alert was never answered): Wi-Fi marked public, the WSL switch with no network of its own.
const recorded: Firewall = {
  profiles: [
    { name: 'Domain', enabled: 'True', inbound: 'Block' },
    { name: 'Private', enabled: 'True', inbound: 'Block' },
    { name: 'Public', enabled: 'True', inbound: 'Block' }
  ],
  networks: [{ index: 14, category: 'Public' }],
  addresses: [
    { address: '172.19.112.1', index: 79 },
    { address: '192.168.56.1', index: 27 },
    { address: '169.254.196.1', index: 24 },
    { address: '192.168.1.20', index: 14 },
    { address: '127.0.0.1', index: 1 }
  ],
  rules: [
    {
      enabled: 'True',
      direction: 'Inbound',
      action: 'Block',
      profile: 'Public',
      protocol: 'TCP',
      port: 'Any'
    },
    {
      enabled: 'True',
      direction: 'Inbound',
      action: 'Block',
      profile: 'Public',
      protocol: 'UDP',
      port: 'Any'
    }
  ]
}
const allow = {
  enabled: 'True',
  direction: 'Inbound',
  action: 'Allow',
  profile: 'Private',
  protocol: 'TCP',
  port: 'Any'
}
const home = (rules: Firewall['rules'], more: Partial<Firewall> = {}): Firewall => ({
  ...recorded,
  networks: [{ index: 14, category: 'Private' }],
  rules,
  ...more
})
describe('reading Windows Firewall', () => {
  it('judges the recorded computer: closed on its public networks, open to itself', () => {
    expect(judge(recorded, '192.168.1.20')).toEqual({
      state: 'blocked',
      network: 'other',
      blockRule: true
    })
    // The WSL switch has no network profile: Windows treats it as public.
    expect(judge(recorded, '172.19.112.1')).toEqual({
      state: 'blocked',
      network: 'other',
      blockRule: true
    })
    expect(judge(recorded, '127.0.0.1')).toEqual({ state: 'open' })
  })
  it('judges the same computer after its owner allowed the program on public networks', () => {
    // Read from the same Windows later: the two block rules had become allow rules.
    const later = { ...recorded, rules: recorded.rules.map((r) => ({ ...r, action: 'Allow' })) }
    for (const address of ['192.168.1.20', '172.19.112.1', '192.168.56.1']) {
      expect(judge(later, address)).toEqual({ state: 'open' })
    }
  })
  it('knows what a rule for private networks would and would not open', () => {
    const blocked = { state: 'blocked', network: 'private', blockRule: false }
    expect(judge(home([]), '192.168.1.20')).toEqual(blocked)
    // The block rules Windows made are for public networks: they do not count on a private one.
    expect(judge(home(recorded.rules), '192.168.1.20')).toEqual(blocked)
    expect(judge(home([allow]), '192.168.1.20')).toEqual({ state: 'open' })
    expect(judge(home([{ ...allow, profile: 'Domain, Private' }]), '192.168.1.20').state).toBe(
      'open'
    )
    expect(judge(home([{ ...allow, profile: 'Any', protocol: 'Any' }]), '192.168.1.20').state).toBe(
      'open'
    )
    // A block rule wins over an allow rule.
    expect(judge(home([allow, { ...allow, action: 'Block' }]), '192.168.1.20')).toEqual({
      ...blocked,
      blockRule: true
    })
    for (const useless of [
      { ...allow, profile: 'Public' },
      { ...allow, enabled: 'False' },
      { ...allow, direction: 'Outbound' },
      { ...allow, protocol: 'UDP' },
      { ...allow, port: '443' }
    ]) {
      expect(judge(home([useless]), '192.168.1.20')).toEqual(blocked)
    }
    // The same rule does nothing for a network that is not private.
    expect(judge({ ...recorded, rules: [allow] }, '192.168.1.20')).toMatchObject({
      network: 'other'
    })
    expect(
      judge(
        home([allow], { networks: [{ index: 14, category: 'DomainAuthenticated' }] }),
        '192.168.1.20'
      )
    ).toMatchObject({ state: 'blocked', network: 'other' })
  })
  it('sees an open firewall as open, and copes with one item where a list is expected', () => {
    const off = recorded.profiles.map((p) => ({ ...p, enabled: 'False' }))
    expect(judge({ ...recorded, profiles: off }, '192.168.1.20')).toEqual({ state: 'open' })
    const lax = recorded.profiles.map((p) => ({ ...p, inbound: 'Allow' }))
    expect(judge(home([], { profiles: lax }), '192.168.1.20')).toEqual({ state: 'open' })
    const single = { ...home([]), rules: allow, networks: { index: 14, category: 'Private' } }
    expect(judge(single as unknown as Firewall, '192.168.1.20')).toEqual({ state: 'open' })
    expect(judge({} as Firewall, '10.1.2.3')).toMatchObject({ state: 'blocked', network: 'other' })
  })
  it('asks Windows for one rule: this program, inbound, private networks, nothing else', () => {
    const script = allowScript(
      "C:\\Users\\O'Neil\\AppData\\Local\\Director Dev\\app\\Director Dev.exe",
      'Director Dev'
    )
    expect(script).toContain(
      "$exe='C:\\Users\\O''Neil\\AppData\\Local\\Director Dev\\app\\Director Dev.exe'"
    )
    expect(script).toContain(
      "New-NetFirewallRule -Name 'director-remote-director-dev' -DisplayName 'Director Dev (remote control)' -Direction Inbound -Action Allow -Program $exe -Protocol TCP -Profile Private"
    )
    // The only other change: this program's own block rules that cover private networks.
    expect(script).toContain('Get-NetFirewallApplicationFilter -Program $exe')
    expect(script.match(/Disable-NetFirewallRule/g)).toHaveLength(1)
    for (const never of [
      'Set-NetFirewallProfile',
      'netsh',
      'Remove-',
      'Public',
      'Domain',
      '-Enabled False',
      'AllProfiles'
    ]) {
      expect(script).not.toContain(never)
    }
    const read = readScript('C:\\x\\Director.exe')
    for (const change of ['New-', 'Set-', 'Remove-', 'Disable-', 'Enable-', 'netsh']) {
      expect(read).not.toContain(change)
    }
  })
})
describe('before a link is handed out', () => {
  const dir = mkdtempSync(join(tmpdir(), 'firewall-test-'))
  const file = join(dir, 'firewall.json')
  afterEach(() => vi.unstubAllEnvs())
  const start = (text: string, more = {}) => ({ action: 'shareStart', text, name: 'full', ...more })
  it('holds a share the firewall would keep unreachable, asks Windows only on the button, and looks again', async () => {
    vi.stubEnv('APP_FIREWALL_FIXTURE', file)
    writeFileSync(file, JSON.stringify(home([])))
    const audit: string[] = []
    const gate = firewallGate((line) => audit.push(line), 'C:\\Programs\\Director Dev.exe')
    expect(await gate.holds('run-1', start('192.168.1.20'))).toBe(true)
    expect(gate.note('run-1')).toEqual({
      address: '192.168.1.20',
      network: 'private',
      blockRule: false
    })
    expect(gate.note('run-2')).toBeUndefined()
    expect(existsSync(`${file}.asked`)).toBe(false)
    expect(audit.at(-1)).toBe(
      'remote: Windows Firewall for 192.168.1.20: blocked, private network, no rule for this program'
    )
    // The person presses "Allow it" and says no to Windows: nothing changes, and the panel says so.
    expect(await gate.allow('run-1')).toBeUndefined()
    expect(gate.note('run-1')).toMatchObject({ declined: true, network: 'private' })
    expect(readFileSync(`${file}.asked`, 'utf8')).toContain("$exe='C:\\Programs\\Director Dev.exe'")
    // Yes this time: the rule is there, the firewall is read again, the share that waited goes on.
    writeFileSync(`${file}.after`, JSON.stringify(home([allow])))
    expect(await gate.allow('run-1')).toEqual(start('192.168.1.20'))
    expect(gate.note('run-1')).toBeUndefined()
    expect(audit.slice(-2)).toEqual([
      'remote: Windows was asked to allow this program: done',
      'remote: Windows Firewall for 192.168.1.20: open'
    ])
    expect(await gate.holds('run-1', start('192.168.1.20'))).toBe(false)
  })
  it('says a public network is public, and does not hold "this computer only" or "Share anyway"', async () => {
    vi.stubEnv('APP_FIREWALL_FIXTURE', file)
    writeFileSync(file, JSON.stringify(recorded))
    const gate = firewallGate(() => undefined, 'C:\\Programs\\Director Dev.exe')
    expect(await gate.holds('run-1', start('192.168.1.20'))).toBe(true)
    expect(gate.note('run-1')).toEqual({
      address: '192.168.1.20',
      network: 'other',
      blockRule: true
    })
    expect(await gate.holds('run-1', start('192.168.1.20', { anyway: true }))).toBe(false)
    expect(gate.note('run-1')).toBeUndefined()
    writeFileSync(file, 'not an answer')
    expect(await gate.holds('run-1', start('127.0.0.1'))).toBe(false)
  })
  it('does not hold a share back when the firewall cannot be read, and is silent off Windows', async () => {
    const audit: string[] = []
    const gate = firewallGate((line) => audit.push(line), '/usr/bin/director')
    if (process.platform !== 'win32') {
      expect(await gate.holds('run-1', start('192.168.1.20'))).toBe(false)
      expect(audit).toEqual([])
    }
    vi.stubEnv('APP_FIREWALL_FIXTURE', join(dir, 'missing.json'))
    expect(await gate.holds('run-1', start('192.168.1.20'))).toBe(false)
    expect(audit.at(-1)).toMatch(/^remote: Windows Firewall could not be read: Error: ENOENT/)
  })
})
