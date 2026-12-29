import { useEffect, useRef, useState } from 'react'
import { SquareTerminal } from 'lucide-react'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import type { AgentNode } from '@/../../shared/agent-map/types'
import { taskWord } from '@/../../shared/agent-map/names'

const time = new Intl.DateTimeFormat(undefined, { timeStyle: 'short' })
const date = new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric' })
/** The day only where it is not today. */
function since(at: number) {
  const day =
    new Date(at).toDateString() === new Date().toDateString() ? '' : `${date.format(at)}, `
  return `Since ${day}${time.format(at)}`
}

export function Scripts({
  scripts,
  closeRowHint
}: {
  scripts: AgentNode[]
  closeRowHint: () => void
}) {
  const [mode, setMode] = useState<'hover' | 'click'>()
  const hovered = useRef(false)
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined)
  const count = scripts.length
  const label = `${count} ${count === 1 ? 'script' : 'scripts'} running`
  const clear = () => clearTimeout(timer.current)
  const leave = () => {
    clear()
    timer.current = setTimeout(() => setMode((mode) => (mode === 'hover' ? undefined : mode)), 180)
  }
  useEffect(() => () => clearTimeout(timer.current), [])
  return (
    <Popover
      open={!!mode}
      onOpenChange={(open) => {
        clear()
        if (open) {
          hovered.current = false
          closeRowHint()
        }
        setMode(open ? 'click' : undefined)
      }}
    >
      <PopoverTrigger asChild>
        <button
          className="map-scripts"
          type="button"
          aria-label={label}
          onPointerEnter={(e) => {
            if (e.pointerType !== 'mouse') return
            clear()
            closeRowHint()
            if (!mode) {
              timer.current = setTimeout(() => {
                hovered.current = true
                setMode('hover')
              }, 350)
            }
          }}
          onPointerLeave={leave}
          onClick={(e) => {
            e.stopPropagation()
            if (mode === 'hover') {
              e.preventDefault()
              hovered.current = false
              setMode('click')
            }
          }}
          onDoubleClick={(e) => e.stopPropagation()}
        >
          {scripts.slice(0, 3).map((script) => (
            <SquareTerminal key={script.id} size={13} strokeWidth={1.7} aria-hidden="true" />
          ))}
          {count > 3 && <span aria-hidden="true">{count}</span>}
        </button>
      </PopoverTrigger>
      <PopoverContent
        className="director-menu map-scripts-list"
        align="start"
        collisionPadding={8}
        aria-label={label}
        scrollable
        onOpenAutoFocus={(e) => {
          if (mode === 'hover') e.preventDefault()
        }}
        onCloseAutoFocus={(e) => {
          if (hovered.current) e.preventDefault()
        }}
        onPointerEnter={clear}
        onPointerLeave={leave}
        onClick={(e) => e.stopPropagation()}
        onDoubleClick={(e) => e.stopPropagation()}
      >
        <ul tabIndex={0} aria-label="Running scripts">
          {scripts.map((script) => (
            <li key={script.id}>
              <span>{script.name || taskWord(script)}</span>
              {script.start > 0 && (
                <time dateTime={new Date(script.start).toISOString()}>{since(script.start)}</time>
              )}
            </li>
          ))}
        </ul>
      </PopoverContent>
    </Popover>
  )
}
