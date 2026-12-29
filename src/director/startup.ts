// What happens as the app starts: the window shows at once who comes back, with the last picture of
// each terminal, while the programs are still looked for; then they open (comeback.ts).
import { comeback, expectAll } from './comeback'
import { lastClosed } from './last-run'
import { lastScreens } from './last-screen'
import { cutByClose } from './row-facts'
import { root } from './runtime'
import { find, rest } from './setup'
import type { Entry } from './workspace'
import type { Command } from './shared'

export function startup(
  list: Entry[],
  before: string | undefined,
  update: () => void,
  current: () => Entry,
  over: () => boolean
) {
  const pictures = lastScreens(root)
  const back = comeback(update, () => current()?.view, over)
  for (const e of list) {
    rest(e.view)
    cutByClose(e.view.board, lastClosed())
  }
  for (const e of list) {
    expectAll(e.view)
  }
  const nodes = () => list.flatMap((e) => e.view.board.nodes)
  const cleaned = pictures.only(
    nodes()
      .filter((n) => !n.archived)
      .map((n) => n.id)
  )
  let found = false
  const ready = (async () => {
    await cleaned
    const here: Entry[] = []
    for (const e of list.slice()) {
      await find(e.view)
      if (!e.host.reconnect.start(() => void back.open([e], before))) {
        here.push(e)
      }
    }
    found = true
    if (!over()) {
      void back.open(here, before)
    }
  })()
  return {
    ready,
    /** These do not wait until the programs are found. */
    handles: (c: Command) =>
      ['lastScreen', 'keepScreen'].includes(c.action) ||
      (c.action === 'view' && !found && !!current().view.board.nodes.length),
    picture(c: Command) {
      if (c.action === 'lastScreen') {
        return pictures.read(c.id)
      }
      return pictures.keep(nodes().find((n) => !!c.id && n.screen === c.id)?.id, c.text)
    }
  }
}
