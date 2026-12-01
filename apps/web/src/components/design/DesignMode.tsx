import type { JSX } from 'react'
import { DesignAgentPanel } from './DesignAgentPanel'
import { DesignCanvas } from './DesignCanvas'

export function DesignMode(): JSX.Element {
  return (
    <div className="grid min-h-0 min-w-0 grid-cols-[minmax(0,1fr)_360px] max-[900px]:grid-cols-1">
      <DesignCanvas />
      <DesignAgentPanel />
    </div>
  )
}
