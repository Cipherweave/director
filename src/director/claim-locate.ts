function parent(path: string) {
  const up = path.slice(0, path.lastIndexOf('/'))
  return /^\/\/[^/]*$/.test(path) ? path : /^(?:[A-Z]:)?$/.test(up) ? `${up}/` : up
}
export const join = (folder: string, rest: string) =>
  rest ? `${folder.replace(/\/$/, '')}/${rest}` : folder
export function* locating(
  text: string,
  folder: string,
  home: string,
  normal: (text: string, folder?: string, home?: string) => string
): Generator<{ kind: 'real' | 'link'; path: string }, string, string | undefined> {
  let path = normal(text, folder, home),
    rest = ''
  for (let at = path, links = 0; ;) {
    const real = yield { kind: 'real', path: at }
    if (real !== undefined) {
      return join(normal(real), rest)
    }
    const link = links < 20 ? yield { kind: 'link', path: at } : undefined
    if (link) {
      links++
      at = normal(link, parent(at))
      path = join(at, rest)
      continue
    }
    const up = parent(at)
    if (up === at) {
      return path
    }
    rest = join(at.slice(at.lastIndexOf('/') + 1), rest)
    at = up
  }
}
