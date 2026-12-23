import { Picker } from './Picker'
import { onMac } from './mac-keys'
import { PANELS, STEPS, setZoom, usePanelPrefs, zoomOf } from './panel-prefs'

/** Text size of each panel. The same size is set with Ctrl + and Ctrl - over the panel. */
export function PanelText() {
  const prefs = usePanelPrefs()
  return (
    <>
      {PANELS.map(({ id, label }) => (
        <label className="line" key={id}>
          {`${label} text`}
          <Picker
            label={`${label} text size`}
            value={String(zoomOf(prefs, id))}
            choose={(v) => setZoom(id, Number(v))}
            rows={STEPS.map((v) => ({ id: String(v), label: `${v}%` }))}
          />
        </label>
      ))}
      <p>
        {onMac()
          ? 'Over a panel: ⌘ + or ⌘ − or a pinch. ⌘ 0 goes back to 100%.'
          : 'Over a panel: Ctrl + or Ctrl − or Ctrl wheel. Ctrl 0 goes back to 100%.'}
      </p>
    </>
  )
}
