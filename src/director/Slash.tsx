import { command, send } from './client'
const targets: Record<string, string> = {
  '/mcp': 'header .connector-count',
  '/model': '.composer [aria-label="Model"]',
  '/effort': '.composer [aria-label="Effort"]',
  '/usage': '[aria-label="Refresh limits"]',
  '/resume': '.more-tabs',
  '/reload': 'header .reload',
  '/compact': 'header .reload',
  '/login': '.settings-gear',
  '/config': '.settings-gear',
  '/settings': '.settings-gear',
  '/connectors': 'header .connector-count'
}
export async function submitCommand(screen: string, text: string, terminal: () => void) {
  await command({ action: 'slash', id: screen, text })
  terminal()
}
const programCommands = [
  '/mcp',
  '/model',
  '/effort',
  '/usage',
  '/resume',
  '/compact',
  '/login',
  '/config',
  '/settings',
  '/clear',
  '/new',
  '/help',
  '/permissions',
  '/status',
  '/agents',
  '/memory',
  '/context',
  '/skills',
  '/hooks',
  '/plugins',
  '/doctor',
  '/plan',
  '/review',
  '/diff',
  '/init',
  '/cost',
  '/logout',
  '/exit'
]
export const commands = [...Object.keys(targets), '/clear', '/new', '/terminal', '/help']
export function runSlash(key: string) {
  if (key === '/terminal' || key === '/clear' || key === '/new') {
    send(key === '/terminal' ? 'newTerminal' : 'new')
    return
  }
  const button = document.querySelector<HTMLButtonElement>(targets[key])
  button?.click()
  if (key === '/login') {
    requestAnimationFrame(() =>
      document
        .querySelectorAll<HTMLButtonElement>('.sign-help[data-state="closed"]')
        .forEach((el) => el.click())
    )
  }
  if (key === '/usage') {
    const strip = button?.closest('.sys-c')
    strip?.scrollIntoView({ block: 'nearest' })
    strip?.classList.add('show-limits')
    setTimeout(() => strip?.classList.remove('show-limits'), 1800)
  }
  if (key === '/resume') {
    requestAnimationFrame(() =>
      document.querySelector('.runs small:last-of-type')?.scrollIntoView({ block: 'nearest' })
    )
  }
}
export function Slash({
  text,
  choose,
  interactive
}: {
  interactive?: boolean
  text: string
  choose: (key: string) => void
}) {
  const rows = (interactive ? programCommands : commands).filter((x) => x.startsWith(text))
  if (interactive && !rows.length) {
    if (!/^\/\S+$/.test(text)) {
      return null
    }
    rows.push(text)
  }
  return (
    <div className="director-menu slash scrollbar-sleek">
      {rows.length ? (
        rows.map((x) => (
          <button type="button" key={x} onClick={() => choose(x)}>
            {x}
            {!interactive && x === '/compact' && <small>Reload with a short handover</small>}
          </button>
        ))
      ) : (
        <p role="status">Use this command in the program’s Terminal view.</p>
      )}
    </div>
  )
}
