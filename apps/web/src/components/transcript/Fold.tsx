import { useEffect, useState, type JSX, type ReactNode } from 'react'

export const FOLD_MS = 200

export function Fold({ open, keep = false, children }: { open: boolean; keep?: boolean; children: ReactNode }): JSX.Element {
  const [present, setPresent] = useState(open)
  if (open && !present) setPresent(true)
  useEffect(() => {
    if (open || !present) return
    const timer = window.setTimeout(() => setPresent(false), FOLD_MS)
    return () => window.clearTimeout(timer)
  }, [open, present])
  return <div className="transcript-fold" data-open={open ? '' : undefined}>
    {(present || keep) && <div hidden={!present}>{children}</div>}
  </div>
}
