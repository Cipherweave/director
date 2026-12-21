import type { ITheme, Terminal } from '@xterm/xterm'

/** The app's own colours for a terminal inside this element, light or dark as it is now. */
export function terminalTheme(root: HTMLElement): ITheme {
  const swatch = document.createElement('span')
  root.append(swatch)
  function color(token: string) {
    swatch.style.color = `var(--${token})`
    return getComputedStyle(swatch).color
  }
  const theme = {
    background: color('background'),
    foreground: color('foreground'),
    cursor: color('primary'),
    cursorAccent: color('background'),
    selectionBackground: color('accent'),
    black: color('muted-foreground'),
    white: color('foreground'),
    red: color('destructive'),
    green: color('status-success'),
    blue: color('unread'),
    yellow: color('agent-working-text'),
    magenta: color('ai-action-accent'),
    cyan: color('chart-2'),
    brightBlack: color('muted-foreground'),
    brightWhite: color('foreground'),
    brightRed: color('destructive'),
    brightGreen: color('status-success'),
    brightBlue: color('unread'),
    brightYellow: color('agent-working-text'),
    brightMagenta: color('ai-action-accent'),
    brightCyan: color('chart-2')
  }
  swatch.remove()
  return theme
}

/** Gives a terminal these colours, and again whenever the app turns light or dark. */
export function followTheme(root: HTMLElement, term: Terminal) {
  const theme = () => (term.options.theme = terminalTheme(root))
  const colors = new MutationObserver(theme)
  colors.observe(document.documentElement, { attributes: true, attributeFilter: ['class'] })
  theme()
  return colors
}
