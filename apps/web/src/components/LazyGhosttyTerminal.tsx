import type { ComponentProps, JSX } from 'react'
import { lazy, Suspense } from 'react'
import type { GhosttyTerminal } from './GhosttyTerminal'

const Terminal = lazy(async () => ({ default: (await import('./GhosttyTerminal')).GhosttyTerminal }))

export function LazyGhosttyTerminal(props: ComponentProps<typeof GhosttyTerminal>): JSX.Element {
  return <Suspense fallback={<div className={props.className} />}><Terminal {...props} /></Suspense>
}
