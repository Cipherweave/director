import { send } from './client'
export const commands = ['/model', '/effort', '/reload', '/settings', '/connectors', '/terminal']
export function runSlash(key: string) {
  if (key === '/terminal') {
    send('newTerminal')
    return
  }
  const selector: Record<string, string> = {
    '/model': '.composer [aria-label="Model"]',
    '/effort': '.composer [aria-label="Effort"]',
    '/reload': 'header .reload',
    '/settings': '.settings-gear',
    '/connectors': 'header .connector-count'
  }
  document.querySelector<HTMLButtonElement>(selector[key])?.click()
}
export function Slash({ text, choose }: { text: string; choose: (key: string) => void }) {
  const rows = commands.filter((x) => x.startsWith(text))
  return (
    <div className="director-menu slash">
      {rows.length ? (
        rows.map((x) => (
          <button type="button" key={x} onClick={() => choose(x)}>
            {x}
          </button>
        ))
      ) : (
        <p role="status">
          Use this command in the program’s Terminal view.
        </p>
      )}
    </div>
  )
}
