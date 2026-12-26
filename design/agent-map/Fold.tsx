import type { ReactNode } from 'react'
export function Fold({ open, children }: { open: boolean; children: ReactNode }) {
  return (
    <div className="am-fold" data-open={open} inert={!open}>
      <div>{children}</div>
    </div>
  )
}
