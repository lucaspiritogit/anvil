import type { Project } from '@anvil/protocol/types'
import type { GitDeliveryManager } from '../git'
import { requireBranchName } from '../git/repository'

export async function shipTargetBranch(
  gitDelivery: Pick<GitDeliveryManager, 'defaultBranch'>,
  project: Pick<Project, 'path' | 'shipBranch'>
): Promise<string> {
  const configured = project.shipBranch?.trim()
  if (configured) return requireBranchName(configured)
  const branch = await gitDelivery.defaultBranch(project.path)
  if (!branch) throw new Error('Could not find the default branch of this project. Choose a ship target branch in the project settings.')
  return requireBranchName(branch)
}
