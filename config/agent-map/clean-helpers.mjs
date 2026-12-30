import { execFileSync } from 'node:child_process'
import { existsSync, readdirSync, realpathSync, writeFileSync } from 'node:fs'
import { dirname, join, sep } from 'node:path'

// The checklist check uses the window's mark because the board does not store it.
export const shownMark = (page, row) =>
  page.evaluate((text) => {
    const label = [...document.querySelectorAll('.am-text')]
      .filter((e) => e.textContent === text)
      .at(-1)
    return label?.closest('.am-task')?.querySelector('.am-box')?.getAttribute('data-mark')
  }, row)

export async function checkHelpers({ page, cmd, state, root, until, note, received, release }) {
  const model = 'claude-haiku-5-5'
  const director = await root()
  const folder = director.folder || (await state()).folder
  await cmd('settings', {
    settings: {
      ...(await state()).settings,
      force: true,
      realTerminal: true,
      teamTerminal: true,
      manager: { agent: 'claude', model, folder },
      helper: { agent: 'claude', model, folder }
    }
  })
  const node = async (name, parent) =>
    (await state()).board.nodes.find((n) => n.name === name && n.parent === parent && !n.removed)
  const send = (id, text) => cmd('send', { id, text })
  await send(director.id, 'DEMO_ROWS_MANAGER')
  const manager = await until(
    async () => {
      const n = await node('Demo manager', director.id)
      return n?.ready && n
    },
    'clean helpers: manager ready on the map',
    90000
  )
  note('PASS clean helpers: manager ready on the map')

  for (const number of [1, 2]) {
    const name = `Demo helper ${number}`
    const row = `Check demo note ${number}`
    const point = `clean helpers: helper ${number}`
    await send(manager.id, `DEMO_ROWS_START_${number}`)
    await until(
      async () => (await node(name, manager.id))?.state === 'Working',
      `${point} working under the manager on the map`,
      90000
    )
    await until(() => received(number), `${point} received its assigned task`, 60000)
    await until(async () => (await shownMark(page, row)) === 'doing', `${point} row is doing`)
    note(`PASS ${point} is on the map, received its task and has a doing row`)

    release(number)
    await until(
      async () => {
        const result = (await node(name, manager.id))?.result
        return result?.handed && result.text === `Demo note ${number} checked.`
      },
      `${point} handed in its result`,
      60000
    )
    await until(
      () => shownMark(page, row).then((mark) => mark === 'started'),
      `${point} row returns to started`
    )
    note(`PASS ${point} handed in its result and its row is started, awaiting review`)
  }
}

export const helperSignals = (home) => ({
  received: (number) => existsSync(join(home, `demo-task-${number}`)),
  release: (number) => writeFileSync(join(home, `demo-report-${number}`), '')
})

export const demoPids = (home) =>
  readdirSync(home)
    .filter((name) => /^demo-process-\d+$/.test(name))
    .map((name) => Number(name.slice('demo-process-'.length)))

export function demoProcessGone(pid) {
  try {
    process.kill(pid, 0)
    return false
  } catch (error) {
    if (error.code === 'ESRCH') {
      return true
    }
    throw error
  }
}

// The app can exit before its renderer or command host. All run out of this package.
export function packageProcessesGone(exe) {
  const folder = dirname(realpathSync.native(exe)) + sep
  if (process.platform === 'win32') {
    const found = execFileSync(
      'powershell.exe',
      [
        '-NoProfile',
        '-NonInteractive',
        '-Command',
        'Get-CimInstance Win32_Process | Where-Object { $_.ExecutablePath -and $_.ExecutablePath.StartsWith($env:DIRECTOR_TEST_PACKAGE, [StringComparison]::OrdinalIgnoreCase) } | Select-Object -ExpandProperty ProcessId'
      ],
      {
        env: { ...process.env, DIRECTOR_TEST_PACKAGE: folder },
        encoding: 'utf8',
        timeout: 10000,
        windowsHide: true
      }
    )
    return !found.trim()
  }
  return !readdirSync('/proc').some((pid) => {
    if (!/^\d+$/.test(pid)) {
      return false
    }
    try {
      return realpathSync(`/proc/${pid}/exe`).startsWith(folder)
    } catch {
      return false
    }
  })
}
