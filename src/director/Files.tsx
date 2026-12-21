import { useState, useEffect, useLayoutEffect, useRef } from 'react'
import { Paperclip, X } from 'lucide-react'
import { command, report } from './client'
import type { Stored } from './shared'
export const fileHint = 'Up to 8 files, 20 MB total. Images up to 5 MB each.'
export function Attach({
  files,
  update,
  fail
}: {
  files: File[]
  update: (files: File[]) => void
  fail: (s: string) => void
}) {
  const input = useRef<HTMLInputElement>(null)
  const pending = useRef(files)
  useLayoutEffect(() => {
    pending.current = files
  }, [files])
  function add(list: FileList | null) {
    if (!list?.length) {
      return
    }
    const next = [...pending.current, ...Array.from(list)]
    if (
      next.length > 8 ||
      next.reduce((n, f) => n + f.size, 0) > 20000000 ||
      next.some((f) => f.type.startsWith('image/') && f.size > 5000000)
    ) {
      fail(fileHint)
      return
    }
    if (
      next.some((f) => f.type.startsWith('image/') && !/^image\/(png|jpeg|gif|webp)$/.test(f.type))
    ) {
      fail('Choose a PNG, JPEG, GIF or WebP image.')
      return
    }
    pending.current = next
    fail('')
    update(next)
  }
  useLayoutEffect(() => {
    const el = input.current?.closest<HTMLElement>('.composer')
    function put(e: DragEvent | ClipboardEvent) {
      const data = 'clipboardData' in e ? e.clipboardData : e.dataTransfer
      if (data?.files.length) {
        e.preventDefault()
        add(data.files)
      }
    }
    el?.addEventListener('paste', put)
    el?.addEventListener('drop', put)
    return () => {
      el?.removeEventListener('paste', put)
      el?.removeEventListener('drop', put)
    }
  })
  return (
    <>
      <input
        hidden
        ref={input}
        type="file"
        multiple
        onChange={(e) => {
          add(e.target.files)
          e.target.value = ''
        }}
      />
      <button
        type="button"
        aria-label="Attach files"
        title={fileHint}
        onClick={() => input.current?.click()}
      >
        <Paperclip size={16} />
      </button>
    </>
  )
}
function Picture({ file }: { file: File | Stored }) {
  const [src, set] = useState('')
  const ref = useRef<HTMLDialogElement>(null)
  const source = file instanceof File ? file : file.key
  useEffect(() => {
    let active = true
    if (source instanceof File) {
      const reader = new FileReader()
      reader.onload = () => set(String(reader.result))
      reader.readAsDataURL(source)
      return () => reader.abort()
    }
    void command<string>({ action: 'preview', text: source })
      .then((data) => {
        if (active) {
          set(data)
        }
      })
      .catch(report)
    return () => {
      active = false
    }
  }, [source])
  return (
    <>
      <button type="button" onClick={() => ref.current?.showModal()}>
        <img alt={file.name} src={src || undefined} />
      </button>
      <dialog ref={ref} onClick={() => ref.current?.close()}>
        <img src={src || undefined} alt={file.name} />
      </dialog>
    </>
  )
}
export function Files({
  files,
  remove
}: {
  files?: (File | Stored)[]
  remove?: (i: number) => void
}) {
  if (!files?.length) {
    return null
  }
  return (
    <div className="files">
      {files.map((f, i) => (
        <div key={i} title={f.name}>
          {f.type.startsWith('image/') ? <Picture file={f} /> : <span>{f.name}</span>}
          {remove && (
            <button aria-label={`Remove ${f.name}`} onClick={() => remove(i)}>
              <X size={14} />
            </button>
          )}
        </div>
      ))}
      {remove && <small>{fileHint}</small>}
    </div>
  )
}

export function uploads(files: File[]) {
  return Promise.all(
    files.map(async (f) => ({
      name: f.name,
      type: f.type,
      bytes: new Uint8Array(await f.arrayBuffer())
    }))
  )
}
