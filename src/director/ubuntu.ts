export function linuxFolder(path: string) {
  const unc = /^\\\\(?:wsl\.localhost|wsl\$)\\Ubuntu(?:\\|$)/i
  if (unc.test(path)) {
    return path.replace(unc, '/').replaceAll('\\', '/')
  }
  if (/^\/(?!\/)/.test(path)) {
    return path
  }
  if (/^[a-z]:[\\/]/i.test(path)) {
    return undefined
  }
  throw new Error('Choose an absolute path in Ubuntu or on a Windows drive.')
}
export function ubuntuShare(home: string) {
  return `\\\\wsl.localhost\\Ubuntu${home.replaceAll('/', '\\')}`
}
