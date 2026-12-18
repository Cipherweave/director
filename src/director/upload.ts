import { mkdirSync, writeFileSync, readFileSync } from 'node:fs'
import { join, extname } from 'node:path'
import { randomUUID } from 'node:crypto'
import { root, providerPath } from './runtime'
import type { Upload, Stored } from './shared'
import { checkUploads } from './shared'

function local(key: string) {
  if (!/^[a-f0-9-]{36}\/[a-f0-9-]{36}(?:\.[a-z0-9]{1,12})?$/i.test(key)) {
    throw new Error('Unknown attachment.')
  }
  return join(root, 'attachments', key)
}
export function saveUploads(session: string, files: Upload[] = []) {
  checkUploads(files)
  return files.map(({ name, bytes, type }) => {
    const ext = extname(name)
    const key = `${session}/${randomUUID()}${/^\.[a-z0-9]{1,12}$/i.test(ext) ? ext : ''}`
    const path = local(key)
    mkdirSync(join(root, 'attachments', session), { recursive: true, mode: 0o700 })
    writeFileSync(path, bytes, { flag: 'wx', mode: 0o600 })
    return { name, type, key }
  })
}
export function preview(file: Stored) {
  return `data:${file.type};base64,${readFileSync(local(file.key)).toString('base64')}`
}
export function content(text: string, files: Stored[], folder: string, claude: boolean) {
  const images = []
  for (const f of files) {
    const path = providerPath(folder, local(f.key))
    if (!f.type.startsWith('image/')) {
      text += `\nAttached document ${JSON.stringify(f.name)}: ${JSON.stringify(path)}`
    } else {
      images.push(
        claude
          ? {
              type: 'image',
              source: {
                type: 'base64',
                media_type: f.type,
                data: readFileSync(local(f.key)).toString('base64')
              }
            }
          : { type: 'localImage', path }
      )
    }
  }
  return claude && !images.length ? text : [{ type: 'text', text }, ...images]
}
