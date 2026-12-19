import { memo } from 'react'
import type { JSX } from 'react'
import { useStore } from '../state/store'
import { useWorkspaceUsage, workspaceUsageProviders } from '../workspace-usage-limits'
import { ProviderLimits } from './ProviderLimits'

export const WorkspaceUsageLimits = memo(function WorkspaceUsageLimits({ className }: { className?: string }): JSX.Element | null {
  const workspaceId = useStore((state) => state.activeWorkspaceId)
  const snapshot = useWorkspaceUsage((state) => workspaceId ? state[workspaceId] : undefined)
  if (!workspaceId || !snapshot) return null
  return <ProviderLimits providers={workspaceUsageProviders(snapshot)} className={className} />
})
