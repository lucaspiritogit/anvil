import type { ProjectBranches, ProjectGitStatus, TaskCheckoutMode } from '@anvil/protocol/types'

export type NewTaskCheckout = 'worktree-base' | 'worktree-current' | 'checkout'

export interface NewTaskCheckoutChoice {
  id: NewTaskCheckout
  label: string
  mode: TaskCheckoutMode
  startBase?: string
}

export function checkoutChoices(branches: ProjectBranches | null, status: ProjectGitStatus | undefined, project = true): NewTaskCheckoutChoice[] {
  const current = branches?.currentBranch ?? null
  if (!project) return [{ id: 'checkout', label: 'Checkout · workspace', mode: 'local' }]
  if (status && (!status.pathExists || !status.gitAvailable)) return [{ id: 'checkout', label: 'Checkout · no Git', mode: 'local' }]
  if (status?.isRepository === false) return [
    { id: 'worktree-base', label: 'Worktree · initialize Git', mode: 'worktree' },
    { id: 'checkout', label: 'Checkout · no Git', mode: 'local' }
  ]
  const base = branches?.defaultWorktreeBase ?? null
  const baseName = branches?.defaultBranch ?? base?.name.replace(/^[^/]+\//, '') ?? 'main'
  return [
    { id: 'worktree-base', label: `Worktree · ${baseName}`, mode: 'worktree', ...(base ? { startBase: base.ref } : {}) },
    { id: 'worktree-current', label: 'Worktree · current branch', mode: 'worktree' },
    { id: 'checkout', label: `Checkout · ${current ?? baseName}`, mode: 'local' }
  ]
}
