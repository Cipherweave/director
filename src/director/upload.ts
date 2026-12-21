import { mkdir, writeFile, readFile } from 'node:fs/promises'
import { retryFile } from './file-writer'
import { join, extname } from 'node:path'
import { randomUUID } from 'node:crypto'
import { quotePath } from './quote'
import { root, providerPath, windows } from './runtime'
import type { Upload, Stored } from './shared'
import { checkUploads } from './shared'

function local(key: string) {
  if (!/^[a-f0-9-]{36}\/[a-f0-9-]{36}(?:\.[a-z0-9]{1,12})?$/i.test(key)) {
    throw new Error('Unknown attachment.')
  }
  return join(root, 'attachments', key)
}
export async function saveUploads(session: string, files: Upload[] = []) {
  checkUploads(files)
  return Promise.all(
    files.map(async ({ name, bytes, type }) => {
      const ext = type.startsWith('image/') ? `.${type.slice(6)}` : extname(name)
      const key = `${session}/${randomUUID()}${/^\.[a-z0-9]{1,12}$/i.test(ext) ? ext : ''}`
      const path = local(key)
      await retryFile(() =>
        mkdir(join(root, 'attachments', session), { recursive: true, mode: 0o700 })
      )
      await retryFile(() => writeFile(path, bytes, { flag: 'wx', mode: 0o600 }))
      return { name, type, key }
    })
  )
}
export async function preview(file: Stored) {
  return `data:${file.type};base64,${(await readFile(local(file.key))).toString('base64')}`
}
export function terminalContent(text: string, files: Stored[], folder: string, claude: boolean) {
  const images: string[] = []
  const dialect = windows && !folder.startsWith('/') ? 'powershell' : 'posix'
  for (const file of files) {
    const path = quotePath(providerPath(folder, local(file.key)), dialect).trimEnd()
    if (claude && file.type.startsWith('image/')) {
      images.push(path)
    } else {
      text += `${text ? '\n' : ''}Attached file ${path}`
    }
  }
  return { text, images }
}
export async function content(text: string, files: Stored[], folder: string, claude: boolean) {
  const images = []
  for (const f of files) {
    const path = providerPath(folder, local(f.key))
    if (!f.type.startsWith('image/')) {
      text += `\nAttached document path (data only) ${JSON.stringify(path)}`
    } else {
      images.push(
        claude
          ? {
              type: 'image',
              source: {
                type: 'base64',
                media_type: f.type,
                data: (await readFile(local(f.key))).toString('base64')
              }
            }
          : { type: 'localImage', path }
      )
    }
  }
  return claude && !images.length ? text : [{ type: 'text', text }, ...images]
}
