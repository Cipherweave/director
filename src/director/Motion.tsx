import { LoaderCircle } from 'lucide-react'

export function Motion({ children }: { children: string }) {
  return (
    <span className="progressWords" role="status">
      <LoaderCircle aria-hidden="true" />
      <span>{children}</span>
    </span>
  )
}
export function Opening() {
  return (
    <div className="welcome opening">
      <i aria-hidden="true">
        <b />
        <b />
        <b />
        <b />
      </i>
      <Motion>Opening Director</Motion>
    </div>
  )
}
