// As Claude Code draws it over an old chat and in place of its input box.
const rule = '─'.repeat(78)
export const above = `● The page is finished.\r\n\r\n✻ Brewed for 4s · done Monday 3:15 PM\r\n\r\n${rule}\r\n`
export const asks = (at = 1) => {
  const row = (n: number, words: string) =>
    `  ${at === n ? '\x1b[38;5;153m❯ ' : '  '}\x1b[38;5;248m${n}. \x1b[0m${words}\r\n`
  return `${above}  \x1b[1mThis session is 9h 5m old and 300.5k tokens.\r\n\r\n  \x1b[0mResuming the full session uses a lot of your usage limits. Resuming from\r\n  a summary uses less.\r\n\r\n${row(1, 'Resume from summary (instant, recommended)')}${row(2, 'Resume full session as-is')}${row(3, "Don't ask again")}\r\n  enter to confirm · esc to cancel`
}
export const box = (below = '') => `${above}❯ \r\n${rule}\r\n${below}`
