import { Maximize2, Minimize2 } from 'lucide-react'
import { Tooltip, TooltipTrigger, TooltipContent } from '@/components/ui/tooltip'
import { PANELS, setBig, usePanelPrefs, type PanelId } from './panel-prefs'

/** One quiet button in a panel's header: larger, and back to where it was. */
export function PanelSize({ id }: { id: PanelId }) {
  const on = usePanelPrefs().big === id
  const name = PANELS.find((p) => p.id === id)!.label
  const text = on ? `Back to normal size` : `Make ${name.toLowerCase()} larger`
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <button
          type="button"
          className="panel-size"
          aria-label={text}
          aria-pressed={on}
          onClick={() => setBig(on ? '' : id)}
        >
          {on ? <Minimize2 /> : <Maximize2 />}
        </button>
      </TooltipTrigger>
      <TooltipContent side="bottom">{text}</TooltipContent>
    </Tooltip>
  )
}
