import { useEffect, useState } from 'react'
import { Button } from '@/components/ui/button'
import { command, report } from './client'
import type { ShareState } from './remote-state'

/** The link as squares a phone's camera reads: drawn here, dark on white in both themes. */
function Squares({ text }: { text: string }) {
  const [code, show] = useState<{ text: string; size: number; path: string }>()
  useEffect(() => {
    let active = true
    void import('qrcode')
      .then(({ default: qr }) => {
        const { size, data } = qr.create(text, { errorCorrectionLevel: 'M' }).modules
        let path = ''
        for (let i = 0; i < data.length; i++) {
          if (data[i]) {
            path += `M${i % size} ${Math.floor(i / size)}h1v1h-1z`
          }
        }
        if (active) {
          show({ text, size, path })
        }
      })
      .catch((error) => {
        if (active) {
          show({ text, size: 0, path: '' })
          report(error)
        }
      })
    return () => {
      active = false
    }
  }, [text])
  if (code?.text !== text) {
    return <small>Preparing code…</small>
  }
  const { size, path } = code
  if (!size) {
    return <small>Could not prepare the code. Try New link.</small>
  }
  return (
    <svg
      className="phone-code"
      role="img"
      aria-label="Code for the phone's camera"
      viewBox={`-3 -3 ${size + 6} ${size + 6}`}
      shapeRendering="crispEdges"
    >
      <rect x="-3" y="-3" width={size + 6} height={size + 6} fill="#fff" />
      <path d={path} fill="#000" />
    </svg>
  )
}
/** In the share panel: a phone is let in only after this button, with its own small page. */
export function PhoneShare({ state }: { state: ShareState }) {
  const turn = (text: string) => void command({ action: 'sharePhone', text }).catch(report)
  if (state.address === 'relay' || state.address.startsWith('127.')) {
    return <small>To use a phone, share with an address of your network instead.</small>
  }
  if (!state.phone) {
    return (
      <Button variant="outline" size="sm" className="phone-open" onClick={() => turn('on')}>
        Open on a phone
      </Button>
    )
  }
  return (
    <div className="phone-share">
      {state.phoneLink ? (
        <Squares text={state.phoneLink} />
      ) : (
        <small>Press New link to connect a phone.</small>
      )}
      <div>
        <small>
          Scan this with the phone’s camera. The phone must be on the same network. Its browser
          warns that it does not know this computer: that is expected here, so choose to continue.
          Do this only on a network you trust.
        </small>
        <Button variant="outline" size="sm" className="phone-open" onClick={() => turn('off')}>
          Switch phones off
        </Button>
      </div>
    </div>
  )
}
