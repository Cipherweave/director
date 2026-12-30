import type { PointerEvent } from 'react'
import { gb } from '@/components/agent-map/ComputerMeters'
import type { Part } from '../shared/agent-map/shares'

export const arc = 'M3.5 42A36.5 36.5 0 0 1 76.5 42'
export const len = Math.PI * 36.5
const last = ['rest', 'system', 'unknown']
export const ordered = (parts: Part[]) =>
  [...parts].sort((a, b) => last.indexOf(a.kind) - last.indexOf(b.kind) || b.percent - a.percent)

export const partPercent = (value: number) =>
  value > 0 && value < 0.1 ? '<0.1%' : `${Number(value.toFixed(1))}%`

/** One number: how much of the memory, or else of the whole computer. */
export function partSize(part: Part) {
  if (part.bytes == null) return partPercent(part.percent)
  return part.bytes >= 1024 ** 3
    ? gb(part.bytes)
    : part.bytes >= 1024 ** 2
      ? `${(part.bytes / 1024 ** 2).toFixed(1)} MB`
      : part.bytes >= 1024
        ? `${(part.bytes / 1024).toFixed(1)} KB`
        : `${part.bytes} B`
}
export const partAmount = (part: Part) =>
  part.bytes == null ? partSize(part) : `${partSize(part)} · ${partPercent(part.percent)}`

export function partAtDistance(
  chunks: { part: Part; start: number; end: number }[],
  distance: number,
  unitsPerPixel: number,
  canOpen: boolean
) {
  // A disk share can occupy less than one screen pixel. Give its action a usable target.
  const director = canOpen ? chunks.find(({ part }) => part.kind === 'director') : undefined
  if (
    director &&
    director.end - director.start < 2 * unitsPerPixel &&
    Math.abs(distance - (director.start + director.end) / 2) <= 2 * unitsPerPixel
  ) {
    return director.part
  }
  return chunks.find((chunk) => distance <= chunk.end)?.part ?? chunks.at(-1)?.part
}

export function ShareArc({
  parts,
  active,
  mark,
  press,
  scale = 1
}: {
  parts: Part[]
  active?: string
  mark: (part?: Part) => void
  press?: (part: Part) => void
  scale?: number
}) {
  let start = 0
  const chunks = parts.map((part, index) => {
    const size = (part.percent / 100) * len
    const gap = Math.min(size / 3, 1 / scale)
    const chunk = {
      part,
      start,
      end: start + size,
      offset: start + (index ? gap : 0),
      size: size - (index ? gap : 0) - (index < parts.length - 1 ? gap : 0)
    }
    start += size
    return chunk
  })

  function hit(event: PointerEvent<SVGPathElement> | React.MouseEvent<SVGPathElement>) {
    const svg = event.currentTarget.ownerSVGElement
    const transform = svg?.getScreenCTM()
    if (!transform) return
    const { x, y } = new DOMPoint(event.clientX, event.clientY).matrixTransform(transform.inverse())
    const distance = (Math.atan2(Math.max(0, 42 - y), 40 - x) / Math.PI) * len
    return partAtDistance(chunks, distance, 1 / Math.hypot(transform.a, transform.b), !!press)
  }

  return (
    <>
      {chunks.map(({ part, offset, size }) => (
        <path
          key={part.key}
          d={arc}
          className="share-part"
          data-neutral={last.includes(part.kind)}
          data-mark={active ? (active === part.key ? 'on' : 'off') : undefined}
          data-opens={part.kind === 'director'}
          strokeDasharray={`0 ${offset} ${size} 999`}
        />
      ))}
      {!!parts.length && (
        <path
          className="share-hit"
          d={arc}
          strokeDasharray={`${start} 999`}
          style={{
            cursor:
              parts.find((part) => part.key === active)?.kind === 'director' && press
                ? 'pointer'
                : undefined
          }}
          onPointerMove={(event) => mark(hit(event))}
          onPointerLeave={() => mark()}
          onClick={(event) => {
            const part = hit(event)
            if (part) press?.(part)
          }}
        />
      )}
    </>
  )
}
