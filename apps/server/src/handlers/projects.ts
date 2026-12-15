import type { HandlerRegistry } from '../handler-registry'
import { randomUUID } from 'node:crypto'
import { basename, dirname, isAbsolute, join } from 'node:path'
import { homedir } from 'node:os'
import { mkdir, readdir, realpath, rm, stat } from 'node:fs/promises'
import type { ProjectMemory } from '../memory/project-memory'
import type { TaskContext } from '../tasks/context'
import type { TaskExecution } from '../tasks/task-execution'
import type { Project, ProjectFolderListing } from '@anvil/protocol/types'
import { listProjectFiles, projectFileError } from '../project-files'
import { usesManagedWorktree, usesProjectCheckout } from '../tasks/checkout'
import { taskOperationKind } from '../tasks/operations'
import { githubRemoteGit } from '../github-cli'
import { git } from '../git/command'
import { requireBranchName } from '../git/repository'
import { githubRepository } from '@anvil/protocol/github-repository'
import { createProjectImporter } from './project-import'

interface ProjectHandlerDependencies extends Pick<TaskContext, 'store' | 'gitDelivery' | 'agentProcesses'>, Partial<Pick<TaskContext, 'send'>> {
  stopTask: TaskExecution['stopTask']
  deferTaskCleanup: TaskExecution['deferTaskCleanup']
  skipTaskCleanup: TaskExecution['skipTaskCleanup']
  projectMemory?: ProjectMemory
  projectsChanged?(workspaceId: string): void
  cloneRepository?(url: string, destination: string): Promise<void>
}

function cloneUrl(value: string): { url: string; name: string } {
  let parsed: URL
  try {
    parsed = new URL(value.trim())
  } catch {
    throw new Error('Enter a valid HTTPS Git repository URL')
  }
  if (parsed.protocol !== 'https:' || parsed.username || parsed.password || parsed.search || parsed.hash) {
    throw new Error('Enter an HTTPS Git repository URL without credentials, a query, or a fragment')
  }
  const encodedName = parsed.pathname.replace(/\/+$/, '').split('/').at(-1) ?? ''
  let name: string
  try {
    name = decodeURIComponent(encodedName).replace(/\.git$/i, '')
  } catch {
    throw new Error('The Git repository URL contains an invalid repository name')
  }
  if (!name || name === '.' || name === '..' || name.length > 255 || /[<>:"/\\|?*\x00-\x1f]/.test(name) || /[. ]$/.test(name)) {
    throw new Error('The Git repository URL contains an invalid repository name')
  }
  return { url: parsed.href, name }
}

const MAX_LISTED_FOLDERS = 1000

async function browseFolder(input?: string): Promise<ProjectFolderListing> {
  if (input !== undefined && !isAbsolute(input)) throw new Error('Folder path must be absolute')
  const path = await realpath(input ?? homedir())
  if (!(await stat(path)).isDirectory()) throw new Error('Folder path must be a directory')
  const items = (await readdir(path, { withFileTypes: true }))
    .filter((item) => !item.name.startsWith('.') && (item.isDirectory() || item.isSymbolicLink()))
    .sort((left, right) => left.name.localeCompare(right.name))
  const directories: ProjectFolderListing['directories'] = []
  for (const item of items) {
    if (directories.length >= MAX_LISTED_FOLDERS) break
    const child = join(path, item.name)
    if (item.isSymbolicLink() && !(await stat(child).then((info) => info.isDirectory(), () => false))) continue
    const repository = await stat(join(child, '.git')).then(() => true, () => false)
    directories.push({ name: item.name, path: child, repository })
  }
  const parent = dirname(path)
  return { path, parent: parent === path ? null : parent, directories, truncated: directories.length < items.length }
}

async function cloneHttpsRepository(url: string, destination: string): Promise<void> {
  await githubRemoteGit(dirname(destination), ['clone', '--', url, destination], [0], {
    GIT_TERMINAL_PROMPT: '0',
    GCM_INTERACTIVE: 'Never'
  })
}

export function registerProjectHandlers(ipc: HandlerRegistry, {
  store, gitDelivery, agentProcesses, send, stopTask, deferTaskCleanup, skipTaskCleanup, projectMemory, projectsChanged,
  cloneRepository = cloneHttpsRepository
}: ProjectHandlerDependencies): () => Promise<void> {
  const importer = createProjectImporter(store, projectsChanged)
  ipc.handle('projects:import-begin', (input) => importer.begin(input))
  ipc.handle('projects:import-chunk', (input) => importer.chunk(input))
  ipc.handle('projects:import-finish', (importId) => importer.finish(importId))
  ipc.handle('projects:import-cancel', (importId) => importer.cancel(importId))
  const requireCheckoutAvailable = (projectId: string): void => {
    if (store.getTasks().some((task) => task.projectId === projectId &&
      (task.deliveryStatus === 'merge_conflict' || task.mergeConflict))) {
      throw new Error('Resolve or abort the paused task merge before changing this project checkout')
    }
    const conflict = store.getTasks().find((task) => task.projectId === projectId && task.status === 'running' && usesProjectCheckout(task))
    if (!conflict) return
    throw new Error('Wait for the active task using this project checkout to finish')
  }
  ipc.handle('projects:list', () => store.getProjects())
  ipc.handle('projects:files', async ({ projectId }) => {
    const project = store.getProjects().find((item) => item.id === projectId)
    if (!project) return projectFileError(projectId, 'project-not-found', 'Project not found.')
    const result = await listProjectFiles(project)
    // Removal or replacement during a scan must not return a stale project listing.
    if (!store.getProjects().some((item) => item.id === projectId && item.path === project.path)) {
      return projectFileError(projectId, 'project-not-found', 'Project not found.')
    }
    return result
  })

  ipc.handle('projects:browse', ({ path }) => browseFolder(path))

  ipc.handle('projects:add', async ({ path: input, workspaceId = store.getActiveWorkspace().id }) => {
    if (!isAbsolute(input)) throw new Error('Project path must be an absolute directory')
    const path = await realpath(input)
    if (!(await stat(path)).isDirectory()) throw new Error('Project path must be an absolute directory')
    const project: Project = {
      id: randomUUID(),
      name: basename(path) || path,
      path,
      createdAt: Date.now(),
      monthlyTokenLimit: null,
      monthlyCostLimitUsd: null,
      finishOnPush: false,
      shipPushes: false,
      gitPlatform: 'github'
    }
    const added = store.addProject(project, workspaceId)
    projectsChanged?.(workspaceId)
    return added
  })

  ipc.handle('projects:clone', async ({ url, workspaceId = store.getActiveWorkspace().id }) => {
    const repository = cloneUrl(url)
    const root = join(store.getWorkspaceDirectory(workspaceId), 'projects')
    const destination = join(root, repository.name)
    await mkdir(root, { recursive: true, mode: 0o700 })
    try {
      await mkdir(destination, { mode: 0o700 })
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'EEXIST') {
        throw new Error(`A project folder named ${repository.name} already exists in this workspace`)
      }
      throw error
    }
    try {
      await cloneRepository(repository.url, destination)
      const project: Project = {
        id: randomUUID(),
        name: repository.name,
        path: destination,
        createdAt: Date.now(),
        monthlyTokenLimit: null,
        monthlyCostLimitUsd: null,
        finishOnPush: false,
        shipPushes: false,
        gitPlatform: 'github'
      }
      const added = store.addProject(project, workspaceId)
      projectsChanged?.(workspaceId)
      return added
    } catch (error) {
      await rm(destination, { recursive: true, force: true })
      throw error
    }
  })

  ipc.handle('projects:create', async ({ name: input, workspaceId = store.getActiveWorkspace().id }) => {
    const name = input.trim()
    if (!/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(name)) throw new Error('Name the project with letters, numbers, dots, dashes or underscores')
    const root = join(store.getWorkspaceDirectory(workspaceId), 'projects')
    const destination = join(root, name)
    await mkdir(root, { recursive: true, mode: 0o700 })
    try {
      await mkdir(destination, { mode: 0o700 })
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'EEXIST') throw new Error(`A project folder named ${name} already exists in this workspace`)
      throw error
    }
    try {
      await gitDelivery.init(destination)
      const added = store.addProject({
        id: randomUUID(), name, path: destination, createdAt: Date.now(), monthlyTokenLimit: null, monthlyCostLimitUsd: null,
        finishOnPush: false, shipPushes: false, gitPlatform: 'github'
      }, workspaceId)
      projectsChanged?.(workspaceId)
      return added
    } catch (error) {
      await rm(destination, { recursive: true, force: true })
      throw error
    }
  })

  ipc.handle('projects:remove', async (id: string) => {
    const workspaceId = store.getActiveWorkspace().id
    const project = store.getProjects(workspaceId).find((entry) => entry.id === id)
    const memory = projectMemory && 'forWorkspace' in projectMemory
      ? (projectMemory as import('../memory/workspace-project-memory').WorkspaceProjectMemory).forWorkspace(workspaceId) : projectMemory
    const projectTasks = store.getTasks(workspaceId).filter((task) => task.projectId === id)
    if (projectTasks.some((task) => task.deliveryStatus === 'merge_conflict' || task.mergeConflict)) {
      throw new Error('Abort the paused task merge before removing this project')
    }
    if (projectTasks.some((task) => taskOperationKind(store, task.id) === 'merge')) {
      throw new Error('Wait for the task merge attempt to finish before removing this project')
    }
    for (const task of projectTasks) {
      if (project && task.branchName && usesManagedWorktree(task) && agentProcesses.isRunning(task.id)) deferTaskCleanup(task.id, project.path, task.branchName)
      else if (!usesManagedWorktree(task) && agentProcesses.isRunning(task.id)) skipTaskCleanup(task.id)
    }
    store.transaction(() => {
      for (const task of projectTasks) stopTask(task.id, 'Anvil project removed.')
      store.removeProject(id, workspaceId)
    }, workspaceId)
    for (const task of projectTasks) {
      if (agentProcesses.isRunning(task.id)) agentProcesses.cancel(task.id)
      else if (usesManagedWorktree(task)) {
        if (project && task.branchName) void gitDelivery.releaseWorktree(project.path, task.id, task.branchName)
        else void gitDelivery.releaseWorktree(task.id)
      }
    }
    if (memory) {
      try {
        await memory.forgetProject(id)
      } catch (error) {
        console.warn(`Could not remove project memory for project ${id}:`, error)
      }
    }
    projectsChanged?.(workspaceId)
    return store.getProjects(workspaceId)
  })

  ipc.handle('projects:update', (input) => {
    const workspaceId = input.workspaceId ?? store.getActiveWorkspace().id
    if (input.shipBranch?.trim()) requireBranchName(input.shipBranch.trim())
    const previousTarget = store.getProjects(workspaceId).find((item) => item.id === input.id)?.shipBranch
    const project = store.updateProject(input.id, {
      monthlyTokenLimit: input.monthlyTokenLimit,
      monthlyCostLimitUsd: input.monthlyCostLimitUsd,
      finishOnPush: input.finishOnPush,
      shipPushes: input.shipPushes,
      checkCommand: input.checkCommand,
      setupCommand: input.setupCommand,
      autoSetup: input.autoSetup,
      autoShip: input.autoShip,
      shipBranch: input.shipBranch
    }, workspaceId)
    if (project && project.shipBranch !== previousTarget) {
      for (const task of store.getTasks(workspaceId)) {
        if (task.projectId !== project.id || task.deliveryStatus !== 'reviewable' || !task.deliveryError?.startsWith('Could not ship:')) continue
        const cleared = store.updateTask(task.id, { deliveryError: undefined })
        if (cleared) send?.('task:updated', cleared)
      }
    }
    projectsChanged?.(workspaceId)
    return project
  })

  ipc.handle('projects:reveal', (id) => {
    const project = store.getProjects().find((item) => item.id === id)
    if (!project) throw new Error('Project not found')
    return project.path
  })

  ipc.handle('projects:git-status', async (id: string) => {
    const project = store.getProjects().find((item) => item.id === id)
    if (!project) throw new Error('Project not found')
    return gitDelivery.status(project.path)
  })

  ipc.handle('projects:git-init', async (id: string) => {
    const project = store.getProjects().find((item) => item.id === id)
    if (!project) throw new Error('Project not found')
    requireCheckoutAvailable(id)
    return gitDelivery.init(project.path)
  })

  ipc.handle('projects:branches', async (id) => {
    const project = store.getProjects().find((item) => item.id === id)
    if (!project) throw new Error('Project not found')
    return gitDelivery.branches(project.path)
  })

  ipc.handle('projects:github-owner', async (id) => {
    const project = store.getProjects().find((item) => item.id === id)
    if (!project) throw new Error('Project not found')
    try {
      const remote = (await git(project.path, ['remote', 'get-url', 'origin'])).stdout.trim()
      return githubRepository(remote).split('/')[0]
    } catch {
      return null
    }
  })

  ipc.handle('projects:origin-url', async (id) => {
    const project = store.getProjects().find((item) => item.id === id)
    if (!project) throw new Error('Project not found')
    try {
      const remote = (await git(project.path, ['remote', 'get-url', 'origin'])).stdout.trim()
      if (!/^https?:\/\//.test(remote)) return remote || null
      const url = new URL(remote)
      url.username = ''
      url.password = ''
      return url.href
    } catch {
      return null
    }
  })

  ipc.handle('projects:checkout', async ({ projectId, branchName }) => {
    const workspaceId = store.getActiveWorkspace().id
    const project = store.getProjects().find((item) => item.id === projectId)
    if (!project) throw new Error('Project not found')
    requireCheckoutAvailable(projectId)
    const result = await gitDelivery.switchProjectBranch(project.path, branchName)
    projectsChanged?.(workspaceId)
    return result
  })

  ipc.handle('projects:create-branch', async ({ projectId, branchName }) => {
    const workspaceId = store.getActiveWorkspace().id
    const project = store.getProjects().find((item) => item.id === projectId)
    if (!project) throw new Error('Project not found')
    requireCheckoutAvailable(projectId)
    const result = await gitDelivery.createProjectBranch(project.path, branchName)
    projectsChanged?.(workspaceId)
    return result
  })
  return () => importer.close()
}
