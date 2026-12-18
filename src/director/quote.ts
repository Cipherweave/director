export type Dialect = 'posix' | 'powershell' | 'cmd'
export function quotePath(path: string, dialect: Dialect) {
  if (
    !path ||
    [...path].some(
      (c) => c.charCodeAt(0) < 32 || (c.charCodeAt(0) >= 127 && c.charCodeAt(0) <= 159)
    ) ||
    /[\u2028\u2029]/u.test(path)
  ) {
    throw new Error('Choose a local file without control characters.')
  }
  if (path.startsWith('-')) {
    path = (dialect === 'posix' ? './' : '.\\') + path
  }
  if (dialect === 'cmd') {
    if (/["&|<>^%!()]/.test(path)) {
      throw new Error('This file name is unsafe in Command Prompt.')
    }
    return `"${path}" `
  }
  if (dialect === 'powershell') {
    if (/[‘’‚‛]/.test(path)) {
      throw new Error('Choose a path without smart quotes.')
    }
    return `'${path.replaceAll("'", "''")}' `
  }
  return `'${path.replaceAll("'", "'\\''")}' `
}
