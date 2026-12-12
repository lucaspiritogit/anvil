import type { JSX } from 'react'
import { DesignCanvas } from './DesignCanvas'
import { DesignDock } from './DesignDock'

export function DesignMode(): JSX.Element {
  return <DesignCanvas overlay={(anchor) => <DesignDock anchor={anchor} />} />
}
