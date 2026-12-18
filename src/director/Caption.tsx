import { useEffect, useState, type PointerEvent } from 'react'
import { bridge, command, report, send } from './client'

const shape = {
  Minimise: 'M0 5.5h10',
  Maximise: 'M.5.5h9v9h-9z',
  Restore: 'M.5 2.5h7v7h-7zM2.5 2.5v-2h7v7h-2',
  Close: 'M.5.5l9 9m0-9-9 9'
}

function grips(e: PointerEvent<HTMLDivElement>, text: string) {
  const el = e.currentTarget
  if (text === 'begin') {
    if (e.button !== 0) {
      return
    }
    e.preventDefault()
    el.setPointerCapture(e.pointerId)
  } else if (text === 'resize' && !el.hasPointerCapture(e.pointerId)) {
    return
  }
  void command({
    action: 'window',
    text,
    edge: el.dataset.edge,
    x: Math.round(e.screenX),
    y: Math.round(e.screenY)
  }).catch(report)
}

export function Caption() {
  const [max, set] = useState(false)
  const [native, hover] = useState(0)
  useEffect(() => {
    void command<boolean>({ action: 'window' }).then(set).catch(report)
    const off = bridge.maximized(set),
      stop = bridge.caption(hover)
    return () => {
      off()
      stop()
    }
  }, [])
  const labels = ['Minimise', max ? 'Restore' : 'Maximise', 'Close'] as const
  return (
    <>
      <div className="caption">
        {labels.map((label, i) => (
          <button
            type="button"
            key={i}
            title={label}
            aria-label={label}
            data-native={i === 1 ? native : undefined}
            onClick={() => send('window', undefined, ['minimize', 'maximize', 'close'][i])}
          >
            <svg
              aria-hidden="true"
              width="10"
              height="10"
              viewBox="0 0 10 10"
              fill="none"
              stroke="currentColor"
              shapeRendering={i === 2 ? 'geometricPrecision' : 'crispEdges'}
            >
              <path d={shape[label]} />
            </svg>
          </button>
        ))}
      </div>
      {!max &&
        ['n', 's', 'e', 'w', 'nw', 'ne', 'sw', 'se'].map((edge) => (
          <div
            key={edge}
            aria-hidden="true"
            className="window-grip"
            data-edge={edge}
            style={{ cursor: `${edge}-resize` }}
            onPointerDown={(e) => grips(e, 'begin')}
            onPointerMove={(e) => grips(e, 'resize')}
            onLostPointerCapture={(e) => grips(e, 'end')}
          />
        ))}
    </>
  )
}
