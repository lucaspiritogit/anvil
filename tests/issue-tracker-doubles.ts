import { EventEmitter } from 'node:events'
import { randomUUID } from 'node:crypto'
import { mkdtempSync, realpathSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { BatchIssue, Issue } from '@anvil/protocol/anvil-issue-tracker'
import { openTaskTracker as openIssueTracker } from './task-state'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js'
import type { TaskToolConnection, TaskToolSelection } from '../apps/server/src/agents/process-manager'

export const testHome = process.env.ANVIL_TEST_HOME ?? realpathSync(mkdtempSync(join(tmpdir(), 'anvil-issue-tracker-test-')))
export const handlers = new Map<string, (...args: any[]) => any>()
export const app = { isPackaged: true, getPath: () => testHome, getAppPath: () => process.cwd() }
export const powerSaveBlocker = { start: () => 0, stop: () => true }
export class Notification {
  static isSupported(): boolean { return false }
}
export const ipcMain = {
  handle: (name: string, handler: (...args: any[]) => any) => handlers.set(name, handler),
  on: (name: string, handler: (...args: any[]) => any) => handlers.set(name, handler)
}
export const safeStorage = {
  isEncryptionAvailable: () => false,
  encryptString: () => { throw new Error('Use an explicit credential encryption test double') },
  decryptString: () => { throw new Error('Use an explicit credential encryption test double') }
}
export const dialog = {}
export const shell = {}
export class BrowserWindow {}
export const listModels = () => []
export const invalidateWorkspaceModels = () => {}
export const closeModelDiscovery = async () => {}
const agentInstances = new Set<AgentProcessManager>()
export class AgentProcessManager extends EventEmitter {
  constructor(private readonly databasePath?: string, _executor?: unknown, _workspace?: unknown,
    private readonly openTaskTools?: (taskId: string, selection?: TaskToolSelection) => Promise<TaskToolConnection>) {
    super()
    if (process.env.ANVIL_TEST_HOME) agentInstances.add(this)
  }
  async close(): Promise<void> {
    this.active.clear()
    this.removeAllListeners()
  }
  starts: any[] = []
  /** Simulate a tool call from the dispatched agent using its real IPC wiring. */
  async callTool(taskId: string, name: string, args: Record<string, unknown> = {}, source: { server?: string; selection?: TaskToolSelection } = {}) {
    if (!this.active.has(taskId) || !this.openTaskTools) throw new Error('No active task tool connection')
    const connection = await this.openTaskTools(taskId, source.selection)
    const server = connection.mcpServers.find((candidate) => candidate.name === (source.server ?? 'anvil_issue_tracker'))
    if (!server) throw new Error('No issue tool connection')
    const client = new Client({ name: 'task-agent-test', version: '1' })
    try {
      await client.connect(new StreamableHTTPClientTransport(new URL(server.url), { requestInit: { headers: server.headers } }))
      return await client.callTool({ name, arguments: args })
    } finally {
      await connection.close()
      await client.close()
    }
  }
  steering: { taskId: string; sessionId: string; message: string }[] = []
  async steer(input: { taskId: string; sessionId: string; message: string }): Promise<void> {
    if (!this.active.has(input.taskId)) throw new Error('No active turn')
    this.steering.push(input)
  }
  active = new Set<string>()
  isRunning(id: string, workerId?: string): boolean { return this.active.has(workerId ? `${id}:${workerId}` : id) }
  runningWorkers(taskId: string): string[] {
    return [...this.active].filter((key) => key.startsWith(`${taskId}:`)).map((key) => key.slice(taskId.length + 1))
  }
  waiting = new Set<string>()
  wait(taskId: string, jobs: string[]): void {
    if (jobs.length) this.waiting.add(taskId)
    else this.waiting.delete(taskId)
    this.emit('waiting', { taskId, jobs })
  }
  finishWaiting(taskId: string): boolean {
    if (!this.waiting.has(taskId)) return false
    this.wait(taskId, [])
    return true
  }
  isTaskActive(taskId: string): boolean { return this.isRunning(taskId) || this.runningWorkers(taskId).length > 0 }
  start(options: any): void {
    const key = options.workerId ? `${options.taskId}:${options.workerId}` : options.taskId
    if (this.active.has(key)) throw new Error('Concurrent agent started')
    this.active.add(key)
    this.starts.push(options)
  }
  /** Ends a crew worker's turn the way the real manager does: tagged output, then worker-exit. */
  finishWorker(taskId: string, workerId: string, { text = 'Done.', code = 0, sessionId }: { text?: string; code?: number; sessionId?: string } = {}): void {
    if (sessionId) this.emit('worker-session', { taskId, workerId, sessionId })
    this.emit('event', { id: randomUUID(), taskId, workerId, ts: Date.now(), stream: 'stdout', kind: 'output', category: 'message', text })
    this.active.delete(`${taskId}:${workerId}`)
    this.emit('worker-exit', { taskId, workerId, code, cancelled: false, result: { taskId, status: code === 0 ? 'succeeded' : 'failed', output: text, changedFiles: [] } })
  }
  createPlan(taskId: string, inputs: Omit<BatchIssue, 'parentId'>[]): Issue[] {
    const tracker = openIssueTracker(this.starts.findLast((start) => start.taskId === taskId).projectPath, this.starts.findLast((start) => start.taskId === taskId).workspace ? join(this.starts.findLast((start) => start.taskId === taskId).workspace.directory, 'anvil.db') : this.databasePath)
    try {
      const parentId = tracker.listParents().find((parent) => parent.anvilTaskId === taskId)?.id
      if (!parentId) throw new Error('Task has no Anvil issue tracker parent')
      return tracker.createMany(inputs.map((input) => ({ ...input, parentId })))
    } finally {
      tracker.close()
    }
  }
  plan(taskId: string, inputs: Omit<BatchIssue, 'parentId'>[]): void {
    this.createPlan(taskId, inputs)
    this.finishTurn(taskId, 'Plan created in the Anvil issue tracker.')
  }
  completeIssue(taskId: string): void {
    this.finishTurn(taskId, 'Completed through the issue tool.')
  }
  finishTurn(taskId: string, text = 'Done.', code = 0, changedFiles: string[] = []): void {
    this.emit('event', { id: randomUUID(), taskId, ts: Date.now(), stream: 'stdout', kind: 'output', category: 'message', text })
    this.active.delete(taskId)
    this.emit('exit', {
      taskId,
      code,
      cancelled: false,
      result: { taskId, status: code === 0 ? 'succeeded' : 'pending', output: text, changedFiles }
    })
  }
  async startResumed(opts: any): Promise<void> {
    opts.beforeDispatch?.()
    this.start(opts)
    try {
      opts.beforeDispatch?.()
    } catch (error) {
      this.active.delete(opts.taskId)
      this.starts.pop()
      throw error
    }
  }
  cancel(taskId: string, workerId?: string): boolean {
    const workers = workerId ? [workerId] : this.runningWorkers(taskId)
    for (const worker of workers) {
      this.active.delete(`${taskId}:${worker}`)
      this.emit('worker-exit', { taskId, workerId: worker, code: null, cancelled: true })
    }
    if (workerId) return workers.length > 0
    if (!this.active.has(taskId) && workers.length) return true
    this.active.delete(taskId)
    this.emit('exit', { taskId, code: null, cancelled: true })
    return true
  }
}

export class GitDeliveryManager {
  static repository = true
  static failFinalize = false
  static head = 0
  async status(): Promise<any> { return { isRepository: GitDeliveryManager.repository, gitAvailable: true } }
  async prepareBranch(_projectPath?: string, _taskId?: string, _check?: () => void, base?: { commit: string; branch: string }): Promise<any> {
    return { cwd: testHome, baseCommit: base?.commit ?? 'base', branchName: 'task', baseBranch: base?.branch ?? 'main' }
  }
  async checkoutBranch(): Promise<any> { return this.prepareBranch() }
  async resolveWorktreeBase(_projectPath: string, requested: string): Promise<any> {
    return { commit: `base-${requested}`, branch: requested }
  }
  async releaseWorktree(_projectPathOrTaskId: string, _taskId?: string, _expectedBranch?: string): Promise<void> {}
  inspections = new Map<string, string>()
  workerBases = new Map<string, string>()
  commitResults = new Map<string, any>()
  resets: string[] = []
  merges: string[] = []
  conflicts = new Set<string>()
  unresolved: string[] = []
  changed = new Map<string, string[]>()
  taskWorktreePath(): string { return testHome }
  crewCheckoutPath(ownerTaskId: string, name: string): string { return join(testHome, `${ownerTaskId}-${name}`) }
  async addInspectionWorktree(_projectPath: string, ownerTaskId: string, name: string, commit: string): Promise<any> {
    const path = join(testHome, `${ownerTaskId}-${name}`)
    this.inspections.set(path, commit)
    return { path, cwd: path }
  }
  async addWorkerWorktree(_projectPath: string, ownerTaskId: string, name: string, baseCommit: string): Promise<any> {
    const path = join(testHome, `${ownerTaskId}-${name}`)
    this.workerBases.set(name, baseCommit)
    return { path, cwd: path, branchName: `anvil-tmp/${ownerTaskId}-${name}` }
  }
  async commitWorkerWorktree(_projectPath: string, _ownerTaskId: string, name: string): Promise<any> {
    return this.commitResults.get(name) ?? { headCommit: `head-${name}`, hasChanges: true, finisherCommitted: false, filesChanged: 1, additions: 3, deletions: 1 }
  }
  async removeCrewCheckout(_projectPath: string, ownerTaskId: string, name: string): Promise<void> {
    this.inspections.delete(join(testHome, `${ownerTaskId}-${name}`))
    this.workerBases.delete(name)
  }
  async resetTaskWorktree(_projectPath: string, _taskId: string, commit: string): Promise<void> { this.resets.push(commit) }
  snapshots = 0
  applied: [string, string][] = []
  mergeCheckouts: (string | undefined)[] = []
  localChanges = ['src/local.ts']
  async snapshotCheckout(): Promise<string> { return `snapshot-${this.snapshots}` }
  async applyToCheckout(_projectPath: string, from: string, to: string): Promise<void> {
    this.applied.push([from, to])
    this.snapshots++
  }
  async changedPaths(_projectPath: string, from: string, to: string): Promise<string[]> { return from === to ? [] : this.localChanges }
  async dropCheckoutSnapshots(): Promise<void> {}
  async mergeIntoTaskWorktree(_projectPath: string, _taskId: string, branch: string, _message?: string, checkout?: string): Promise<any> {
    this.merges.push(branch)
    this.mergeCheckouts.push(checkout)
    if (this.conflicts.delete(branch)) return { status: 'conflicted', files: ['shared.ts'] }
    return { status: 'merged', headCommit: 'merged' }
  }
  async concludeTaskMerge(_projectPath?: string, _taskId?: string, checkout?: string): Promise<any> {
    this.mergeCheckouts.push(checkout)
    return { unresolved: this.unresolved, headCommit: 'merged' }
  }
  async changedFiles(_projectPath: string, _from: string, to: string): Promise<string[]> { return this.changed.get(to) ?? [] }
  async finalizeBranch(): Promise<any> {
    if (GitDeliveryManager.failFinalize) throw new Error('finalize failed')
    GitDeliveryManager.head++
    return { headCommit: GitDeliveryManager.currentHeadCommit(), hasChanges: true, filesChanged: 1, additions: 1, deletions: 0 }
  }
  async getMergePreview(_path: string, branchName: string): Promise<any> {
    const sourceCommit = GitDeliveryManager.currentHeadCommit()
    return { sourceBranch: branchName, targetBranch: 'main', sourceCommit, targetCommit: 'b'.repeat(40), commitCount: 1 }
  }
  async merge(): Promise<any> { return { status: 'merged', commit: 'd'.repeat(40) } }
  async defaultBranch(): Promise<string | null> { return 'main' }
  async landedBranchRefs(): Promise<{ local: boolean; origin: boolean }> { return { local: false, origin: false } }
  async prepareShipCheckout(projectPath: string): Promise<any> { return { path: projectPath, cwd: projectPath, syncCwd: projectPath, managed: false } }
  async releaseShipCheckout(): Promise<void> {}
  async getDiff(_path: string, base: string, head: string): Promise<any> { return { patch: `${base}..${head}`, commits: [] } }
  async captureWorkingTree(): Promise<void> {}
  async takeWorkingTreeChanges(): Promise<string[]> { return [] }
  async getWorkingTreeDiff(_path: string, paths: string[]): Promise<any> {
    return {
      patch: paths.map((path) => `diff --git a/${path} b/${path}\n--- a/${path}\n+++ b/${path}\n@@ -1 +1 @@\n-old\n+new\n`).join(''),
      commits: [], paths, filesChanged: paths.length, additions: paths.length, deletions: paths.length
    }
  }
  static worktreeHeadValue: string | null = null
  static currentHeadCommit(): string {
    if (GitDeliveryManager.worktreeHeadValue) return GitDeliveryManager.worktreeHeadValue
    if (GitDeliveryManager.head === 0) return 'a'.repeat(40)
    return GitDeliveryManager.head.toString(16).padStart(40, '0')
  }
  async getIssueDiff(_path: string, source: any): Promise<any> {
    if (source.baseCommit && source.headCommit) return { patch: `${source.baseCommit}..${source.headCommit}`, commits: [] }
    if (source.taskBaseCommit && source.taskHeadCommit) return { patch: `${source.taskBaseCommit}..${source.taskHeadCommit}`, commits: [] }
    return null
  }
}

export function resetTestDoubles(): void {
  handlers.clear()
  GitDeliveryManager.repository = true
  GitDeliveryManager.failFinalize = false
  GitDeliveryManager.head = 0
  GitDeliveryManager.worktreeHeadValue = null
  for (const agent of agentInstances) {
    agent.removeAllListeners()
    agent.active.clear()
    agent.starts.length = 0
    agent.steering.length = 0
  }
  agentInstances.clear()
  for (const [object, descriptors] of doubleDefaults) {
    for (const key of Reflect.ownKeys(object)) {
      if (!(key in descriptors)) Reflect.deleteProperty(object, key)
    }
    Object.defineProperties(object, descriptors)
  }
}

const doubleDefaults = [app, powerSaveBlocker, ipcMain, safeStorage, dialog, shell,
  AgentProcessManager.prototype, GitDeliveryManager.prototype]
  .map((object) => [object, Object.getOwnPropertyDescriptors(object)] as const)
