import type { JSX } from 'react'

/*
 * The placeholder shell painted before main reports readiness. Its shape mirrors
 * the real 304px sidebar plus canvas so the first paint does not jump when the
 * live workspace replaces it. Decorative bars are hidden from assistive tech;
 * the container announces the wait once through role="status".
 */
const BAR = 'animate-pulse rounded-ui-xs bg-raised motion-reduce:animate-none'

export function AppSkeleton(): JSX.Element {
  return (
    <div role="status" aria-label="Loading Anvil" className="grid h-full min-h-0 grid-cols-[304px_1fr] overflow-hidden bg-void max-[700px]:grid-cols-1">
      <div aria-hidden="true" className="flex min-h-0 flex-col px-4 max-[700px]:hidden">
        <div className="flex h-11 shrink-0 items-center"><div className={`h-3 w-16 ${BAR}`} /></div>
        <div className="flex flex-col gap-4 pt-3">
          {Array.from({ length: 12 }, (_, index) => <div key={index} className={`h-3 ${BAR}`} style={{ width: `${45 + index * 17 % 40}%` }} />)}
        </div>
      </div>
      <div aria-hidden="true" className="flex min-h-0 min-w-0 flex-col pr-2 pb-2 pt-11 max-[700px]:p-0">
        <div className="tile flex min-h-0 flex-1 flex-col gap-4 p-8">
          <div className={`h-4 w-1/3 ${BAR}`} />
          <div className={`h-4 w-2/3 ${BAR}`} />
          <div className={`h-4 w-1/2 ${BAR}`} />
        </div>
      </div>
    </div>
  )
}
