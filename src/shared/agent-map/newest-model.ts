// Which Claude model is the newest of its kind. The program's own list says it; the names here only
// stand in until it has been read once.
const newest: Record<string, string> = {
  haiku: 'claude-haiku-5-5',
  sonnet: 'claude-sonnet-5-6',
  opus: 'claude-opus-5-6',
  fable: 'claude-fable-5-2'
}
const ID = /^claude-(haiku|sonnet|opus|fable)-(\d{1,2})(?:-(\d{1,2}))?(?:-\d{8})?(\[1m\])?$/i
/** An agent on one of these always runs the newest one, unless a person chose an older one. */
const FOLLOWS = ['opus', 'sonnet']

function parts(id = '') {
  const m = id.match(ID)
  return m
    ? {
        family: m[1].toLowerCase(),
        version: Number(m[2]) * 100 + Number(m[3] ?? 0),
        long: m[4] ?? ''
      }
    : undefined
}

/** Takes in the ids a program lists. A program that is itself older never turns this back. */
export function learnModels(ids: string[]) {
  for (const id of ids) {
    const found = parts(id)
    if (found && found.version > parts(newest[found.family])!.version) {
      newest[found.family] = id.replace(/\[1m\]$/i, '').replace(/-\d{8}$/, '')
    }
  }
}

/** The full id a family name ("opus") stands for now. */
export const familyModel = (name: string): string | undefined => newest[name.toLowerCase()]

/** An older Opus or Sonnet as the newest one of its kind; every other model as it is. */
export function movedUp(id = '') {
  const found = parts(id)
  return found &&
    FOLLOWS.includes(found.family) &&
    found.version < parts(newest[found.family])!.version
    ? newest[found.family] + found.long
    : id
}
export const isOlder = (id = '') => movedUp(id) !== id

/** The newest listed model of each family, best family first. */
export function newestListed(ids: string[]) {
  return ['fable', 'opus', 'sonnet', 'haiku'].flatMap((family) => {
    const best = ids
      .filter((id) => parts(id)?.family === family)
      .toSorted((a, b) => parts(b)!.version - parts(a)!.version)[0]
    return best ? [best] : []
  })
}

type Chosen = { agent?: string; model?: string; exact?: boolean }
/**
 * What the program is started with. For Opus and Sonnet it is the family name, which the program
 * itself resolves to its newest, so a new release needs no change here.
 */
export function launchModel({ agent, model = '', exact }: Chosen) {
  const found = agent === 'claude' && !exact ? parts(model) : undefined
  return found && FOLLOWS.includes(found.family) ? found.family + found.long.toLowerCase() : model
}
/** A saved choice moves up with its family, unless the person chose exactly that version. */
export function moveUp(c?: Chosen) {
  if (c?.model && c.agent !== 'codex' && !c.exact) {
    c.model = movedUp(c.model)
  }
}
