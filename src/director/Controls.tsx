import { Picker } from './Picker'
import { efforts, type View, type Program } from './shared'
import { useState } from 'react'
import { FolderOpen } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Motion } from './Motion'
import { message, command } from './client'

export function Folder({ agent, preference }: { agent: Program; preference?: View['preference'] }) {
  const [path, set] = useState('')
  const [busy, wait] = useState(false)
  const [error, fail] = useState('')
  async function choose(text?: string) {
    if (busy) {
      return
    }
    wait(true)
    fail('')
    try {
      const previous = preference?.agent === agent ? preference : undefined
      await command({
        action: 'folder',
        text,
        agent,
        model: previous?.model ?? localStorage.getItem(`model.${agent}`) ?? '',
        effort: previous?.effort ?? localStorage.getItem('effort') ?? ''
      })
    } catch (e) {
      fail(message(e))
    } finally {
      wait(false)
    }
  }
  return (
    <form
      className="folder"
      onSubmit={(e) => {
        e.preventDefault()
        if (path.trim()) {
          void choose(path)
        }
      }}
    >
      <div className="line">
        <Input
          disabled={busy}
          aria-invalid={!!error}
          aria-describedby={error ? 'folderError' : undefined}
          value={path}
          aria-label="Folder path"
          placeholder="Folder path"
          title="Paste a folder path and press Enter"
          onChange={(e) => {
            fail('')
            set(e.target.value)
          }}
        />
        <Button disabled={busy} type="button" onClick={() => void choose()}>
          {busy ? (
            <Motion>Checking folder</Motion>
          ) : (
            <>
              <FolderOpen />
              Choose folder
            </>
          )}
        </Button>
      </div>
      {error && (
        <div id="folderError" role="alert">
          {error}
        </div>
      )}
    </form>
  )
}
export function Effort({
  session,
  value,
  set,
  model,
  agent
}: {
  model?: string
  agent?: Program
  session?: boolean
  value: string
  set: (x: string) => void
}) {
  return (
    <Picker
      label="Effort"
      blank={session && !efforts(model, agent).includes(value)}
      value={efforts(model, agent).includes(value) ? value : ''}
      choose={set}
      rows={['low', 'medium', 'high', 'xhigh', 'max', '']
        .map((id, i) => ({
          id,
          label: id || 'Default effort',
          hint: [
            'Quick answers',
            'Everyday work',
            'Detailed analysis',
            'Harder problems',
            'Most thorough',
            'Use program setting'
          ][i]
        }))
        .filter((x) => !x.id || efforts(model, agent).includes(x.id))}
    />
  )
}
