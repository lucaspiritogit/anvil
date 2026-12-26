import { IssueTracker } from './anvil-issue-tracker/tracker'
import { WorkspaceStorage, type AnvilDatabase, type WorkspaceConnection } from './workspace-storage'
import { sqliteTransaction } from './sqlite-transaction'
import type { TaskConversationState } from '@anvil/protocol/types'
import { migrateConversationState, readConversationState, writeConversationState } from './tasks/conversation-state'
import { resetProviderSession } from './tasks/provider-session'
import { moveWorkspaceDirectory, relocateTaskPaths } from './workspace-directories'
import { resolveWorkspaceDirectory } from '@anvil/app-data'
import { normalizeWorkspaceName, readRootConfig, writeRootConfig, type RootConfig } from './root-config'
import { TaskAttachmentStorage } from './task-attachment-storage'
import { TaskMediaStorage } from './task-media-storage'
import { TaskImageStorage } from './task-image-storage'
import { pruneTaskGitConfigs, removeTaskGitConfig } from './git-identity'
import type { PullRequestMerged } from '@anvil/protocol/github-pull-request-state'
import { BUILTIN_AGENTS, getAgent } from './agents/registry'
import { and, asc, desc, eq, gt, gte, inArray, isNotNull, isNull, lt, lte, ne, or, sql } from 'drizzle-orm'
import { existsSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { formatTaskReport } from './tasks/task-report'
import { DEFAULT_WORKSPACE_ID, DEFAULT_TASK_EVENT_PAGE_SIZE, MAX_TASK_EVENT_PAGE_SIZE } from '@anvil/protocol/types'
import type { AnalyticsBreakdown, AnalyticsDailyPoint, AnalyticsFavorite, AnalyticsRange, TaskEventsRequest, TaskEventsPage, TaskMediaEntry, TaskEventCursor, TaskStatus, WorkspaceAnalytics } from '@anvil/protocol/types'
import * as schema from './db/schema'
import { canSettleTask, DEFAULT_SHIPPED_ARCHIVE_MINUTES, isShippedArchiveMinutes, isTaskShipped, settlementDeadline } from '@anvil/protocol/task-settlement'
import { advanceTaskWorkingTime, isTaskWorking, type TaskWorkingTime } from '@anvil/protocol/task-timing'
import { hasIssuePlan } from '@anvil/protocol/task-checkout'
import { isSessionTask, sessionPreview } from '@anvil/protocol/task-sessions'
import { DEFAULT_KEYBINDINGS, normalizeKeybindings } from '@anvil/protocol/keybindings'
import type { Project, Task, TaskComment, TaskEvent, TaskTurnUsage, Settings, TaskExecutionState, Workspace, WorkspacePreferences, ComposerPreferences, TaskResultNotice, TaskResultNoticeChange, TaskResultNoticeKind } from '@anvil/protocol/types'
import { DEFAULT_FONT_SIZE, normalizeFontSize, DEFAULT_OVERVIEW_COLOR, OVERVIEW_COLOR_PATTERN, isWallpaperId } from '@anvil/protocol/appearance'
import { DEFAULT_DIFF_THEMES, normalizeDiffThemes, isDiffThemeName } from '@anvil/protocol/diff-themes'
import { DEFAULT_CREW_DEFAULTS, normalizeCrewDefaults } from '@anvil/protocol/crews'
import type { BoardCard } from '@anvil/protocol/board'

const DEFAULT_SETTINGS: Settings = {
  chatLinkBrowser: 'anvil',
  autoCompactContext: true,
  contextCompactionThreshold: 75,
  shippedArchiveMinutes: DEFAULT_SHIPPED_ARCHIVE_MINUTES,
  fontSize: DEFAULT_FONT_SIZE,
  overviewBackgroundMode: 'color',
  overviewBackgroundColor: DEFAULT_OVERVIEW_COLOR,
  overviewWallpaperId: null,
  defaultAgentId: BUILTIN_AGENTS[0].id,
  defaultModel: BUILTIN_AGENTS[0].defaultModel ?? '',
  caffeineMode: false,
  tailscaleHttps: false,
  tailscaleHttpsPort: 443,
  keybindings: DEFAULT_KEYBINDINGS,
  diffThemes: DEFAULT_DIFF_THEMES,
  crewDefaults: DEFAULT_CREW_DEFAULTS
}

function isTcpPort(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= 1 && value <= 65535
}

const ANALYTICS_TASK_STATUSES: TaskStatus[] = ['pending', 'running', 'succeeded', 'failed', 'cancelled']

function compareAnalyticsBreakdown(left: AnalyticsBreakdown, right: AnalyticsBreakdown): number {
  if (left.taskCount !== right.taskCount) return right.taskCount - left.taskCount
  if (left.label !== right.label) return left.label < right.label ? -1 : 1
  return left.key < right.key ? -1 : left.key > right.key ? 1 : 0
}

function analyticsFavorite(breakdown: AnalyticsBreakdown[]): AnalyticsFavorite | null {
  const favorite = breakdown[0]
  return favorite ? { key: favorite.key, label: favorite.label, taskCount: favorite.taskCount } : null
}

function analyticsDate(timestamp: number): string {
  const date = new Date(timestamp)
  const year = String(date.getFullYear()).padStart(4, '0')
  const month = String(date.getMonth() + 1).padStart(2, '0')
  const day = String(date.getDate()).padStart(2, '0')
  return `${year}-${month}-${day}`
}

function emptyAnalyticsStatusCounts(): Record<TaskStatus, number> {
  return { pending: 0, running: 0, succeeded: 0, failed: 0, cancelled: 0 }
}

/** The settings table stores text, so non-string values are encoded here. */
const SETTING_KEYS = [
  'chatLinkBrowser',
  'autoCompactContext',
  'contextCompactionThreshold',
  'shippedArchiveMinutes',
  'fontSize',
  'defaultAgentId',
  'defaultModel',
  'caffeineMode',
  'tailscaleHttps',
  'tailscaleHttpsPort',
  'keybindings',
  'diffThemes',
  'crewDefaults',
  'overviewBackgroundMode',
  'overviewBackgroundColor',
  'overviewWallpaperId'
] as const

function encodeSetting(key: keyof Settings, value: Settings[keyof Settings]): string {
  if (key === 'autoCompactContext' || key === 'caffeineMode' || key === 'tailscaleHttps') return String(value === true)
  if (key === 'keybindings') return JSON.stringify(value)
  if (key === 'diffThemes') return JSON.stringify(value)
  if (key === 'crewDefaults') return JSON.stringify(normalizeCrewDefaults(value))
  if (key === 'overviewWallpaperId') return isWallpaperId(value) ? value : ''
  return String(value)
}

function decodeKeybindings(value: string): Settings['keybindings'] {
  try {
    return normalizeKeybindings(JSON.parse(value))
  } catch {
    return structuredClone(DEFAULT_KEYBINDINGS)
  }
}

function decodeCrewDefaults(value: string): Settings['crewDefaults'] {
  try {
    return normalizeCrewDefaults(JSON.parse(value))
  } catch {
    return structuredClone(DEFAULT_CREW_DEFAULTS)
  }
}

function decodeDiffThemes(value: string): Settings['diffThemes'] {
  try {
    return normalizeDiffThemes(JSON.parse(value))
  } catch {
    return structuredClone(DEFAULT_DIFF_THEMES)
  }
}

const { projects, taskComments, taskTurnUsage, taskEvents, taskReports, taskResultNotices, tasks, workspaceSettings: settings, workspacePreferences } = schema

type ProjectRow = typeof projects.$inferSelect
type TaskRow = typeof tasks.$inferSelect
type TaskPullRequestRow = typeof schema.taskPullRequests.$inferSelect
type TaskCommentRow = typeof taskComments.$inferSelect
type TaskEventRow = typeof taskEvents.$inferSelect
type TaskResultNoticeRow = typeof taskResultNotices.$inferSelect

/**
 * Rows already arrive with the schema's field names, so mapping to the shared
 * types is only about the optional-versus-null difference: SQLite stores
 * absence as null, while the renderer's types omit the key.
 */
function toProject(row: ProjectRow): Project {
  return {
    id: row.id,
    name: row.name,
    path: row.path,
    createdAt: row.createdAt,
    monthlyTokenLimit: row.monthlyTokenLimit,
    monthlyCostLimitUsd: row.monthlyCostLimitUsd,
    finishOnPush: row.finishOnPush,
    shipPushes: row.shipPushes,
    ...(row.checkCommand === null ? {} : { checkCommand: row.checkCommand }),
    ...(row.worktreeProfile ? { worktreeProfile: row.worktreeProfile } : {}),
    ...(row.setupCommand === null ? {} : { setupCommand: row.setupCommand }),
    ...(row.autoSetup ? {} : { autoSetup: false }),
    ...(row.autoShip ? { autoShip: true } : {}),
    ...(row.shipBranch === null ? {} : { shipBranch: row.shipBranch }),
    gitPlatform: row.gitPlatform
  }
}

function toTask(row: TaskRow): Task {
  return {
    id: row.id,
    checkoutMode: row.checkoutMode,
    ...(row.kind === 'session' ? { kind: 'session' as const } : {}),
    ...(row.parentTaskId === null ? {} : { parentTaskId: row.parentTaskId }),
    ...(row.startBase === null ? {} : { startBase: row.startBase }),
    ...(row.projectId === null ? {} : { projectId: row.projectId }),
    ...(row.crewPattern === null ? {} : { crewPattern: row.crewPattern }),
    workspaceId: row.workspaceId,
    agentId: row.agentId,
    agentLabel: row.agentLabel,
    ...(row.model === null ? {} : { model: row.model }),
    prompt: row.prompt,
    title: row.title,
    ...(row.titlePending && row.kind !== 'session' ? { titlePending: true } : {}),
    cwd: row.cwd,
    status: row.status,
    startedAt: row.startedAt,
    workingTimeMs: row.workingTimeMs,
    ...(row.workingStartedAt === null ? {} : { workingStartedAt: row.workingStartedAt }),
    ...(row.endedAt === null ? {} : { endedAt: row.endedAt }),
    ...(row.reviewedAt === null ? {} : { reviewedAt: row.reviewedAt }),
    ...(row.reviewState ? { reviewState: row.reviewState } : {}),
    ...(row.triage ? { triage: row.triage } : {}),
    ...(row.settledAt === null ? {} : { settledAt: row.settledAt }),
    ...(row.unarchivedAt === null ? {} : { unarchivedAt: row.unarchivedAt }),
    ...(row.interactedAt === null ? {} : { interactedAt: row.interactedAt }),
    exitCode: row.exitCode,
    ...(row.error === null ? {} : { error: row.error }),
    inputTokens: row.inputTokens,
    outputTokens: row.outputTokens,
    cachedTokens: row.cachedTokens,
    totalTokens: row.totalTokens,
    costUsd: row.costUsd,
    ...(row.contextUsed === null ? {} : { contextUsed: row.contextUsed }),
    ...(row.contextSize === null ? {} : { contextSize: row.contextSize }),
    ...(row.contextCompactionError === null ? {} : { contextCompactionError: row.contextCompactionError }),
    ...(row.expectedFiles === null ? {} : { expectedFiles: row.expectedFiles }),
    ...(row.reviewPaths === null ? {} : { reviewPaths: row.reviewPaths }),
    deliveryStatus: row.deliveryStatus,
    ...(row.mergeConflict === null ? {} : { mergeConflict: row.mergeConflict }),
    ...(row.baseBranch === null ? {} : { baseBranch: row.baseBranch }),
    ...(row.branchName === null ? {} : { branchName: row.branchName }),
    ...(row.baseCommit === null ? {} : { baseCommit: row.baseCommit }),
    ...(row.headCommit === null ? {} : { headCommit: row.headCommit }),
    ...(row.pushedCommit === null ? {} : { pushedCommit: row.pushedCommit }),
    ...(row.shippedCommit === null ? {} : { shippedCommit: row.shippedCommit }),
    ...(row.shippedHead === null ? {} : { shippedHead: row.shippedHead }),
    ...(row.shippedBranch === null ? {} : { shippedBranch: row.shippedBranch }),
    ...(row.checks === null ? {} : { checks: row.checks }),
    ...(row.promptQueue?.length ? { promptQueue: row.promptQueue } : {}),
    filesChanged: row.filesChanged,
    additions: row.additions,
    deletions: row.deletions,
    ...(row.deliveryError === null ? {} : { deliveryError: row.deliveryError }),
    ...(row.sessionId === null ? {} : { sessionId: row.sessionId }),
    ...(row.origin ? { origin: row.origin } : {}),
    ...(row.sessionNotes === null ? {} : { sessionNotes: row.sessionNotes }),
    ...(row.sessionQuestions?.length ? { sessionQuestions: row.sessionQuestions } : {}),
    ...(row.sessionTurns ? { sessionTurns: row.sessionTurns } : {})
  }
}

function toTaskResultNotice(row: TaskResultNoticeRow): TaskResultNotice {
  return {
    id: row.id,
    workspaceId: row.workspaceId,
    ...(row.projectId === null ? {} : { projectId: row.projectId }),
    taskId: row.taskId,
    resultVersion: row.resultVersion,
    kind: row.kind,
    ...(row.headCommit === null ? {} : { headCommit: row.headCommit }),
    createdAt: row.createdAt,
    ...(row.seenAt === null ? {} : { seenAt: row.seenAt }),
    ...(row.dismissedAt === null ? {} : { dismissedAt: row.dismissedAt })
  }
}

function toBoardCard(row: typeof schema.boardCards.$inferSelect): BoardCard {
  const { projectId, ...card } = row
  return { ...card, ...(projectId === null ? {} : { projectId }) }
}

function taskResult(task: Task): { kind: TaskResultNoticeKind; headCommit?: string } | undefined {
  if (task.status !== 'succeeded') return undefined
  if (task.deliveryStatus === 'reviewable' || task.deliveryStatus === 'no_changes') {
    return { kind: task.deliveryStatus, ...(task.headCommit ? { headCommit: task.headCommit } : {}) }
  }
  if (task.deliveryStatus === 'unavailable') return { kind: 'completed' }
  return undefined
}

function withCurrentPullRequest(task: Task, link: TaskPullRequestRow | undefined): Task {
  if (!link || task.status !== 'succeeded' || (task.deliveryStatus !== 'reviewable' && task.deliveryStatus !== 'approved') || task.headCommit !== link.headSha) return task
  return {
    ...task,
    pullRequest: {
      number: link.number,
      url: `https://github.com/${link.repository}/pull/${link.number}`
    }
  }
}

function withoutDerived(task: Task): Task {
  const persistedTask = { ...task }
  delete persistedTask.unpricedTokens
  delete persistedTask.budget
  delete persistedTask.pullRequest
  delete persistedTask.reasoningEffort
  delete persistedTask.lastMessage
  delete persistedTask.backgroundJobs
  return persistedTask
}

function withLastMessage(task: Task, summary: string | null | undefined): Task {
  if (!isSessionTask(task)) return task
  const lastMessage = sessionPreview(summary)
  return lastMessage === undefined ? task : { ...task, lastMessage }
}

function unpricedUsage(db: AnvilDatabase, id?: string) {
  return db.select({
    taskId: taskTurnUsage.taskId,
    tokens: sql<number>`sum(${taskTurnUsage.totalTokens})`
  }).from(taskTurnUsage).where(and(isNull(taskTurnUsage.costUsd), id ? eq(taskTurnUsage.taskId, id) : undefined))
    .groupBy(taskTurnUsage.taskId).all()
}

function withExecutionSettings(task: Task, state: TaskExecutionState | undefined): Task {
  if (state?.budget) task = { ...task, budget: state.budget }
  if (state?.factory) {
    const { run, blueprint } = state.factory
    const stage = blueprint.stages[run.stage]
    const worker = run.stage === 'end' ? undefined : stage?.worker ?? blueprint.worker
    const assignment = typeof stage?.prompt === 'string' ? stage.prompt : undefined
    task = { ...task, factoryRun: { ...run, worker, assignment, attemptCount: state.factory.attempts?.length } }
  }
  return state?.reasoningEffort === undefined ? task : { ...task, reasoningEffort: state.reasoningEffort }
}

function toTaskComment(row: TaskCommentRow): TaskComment {
  return {
    id: row.id,
    taskId: row.taskId,
    file: row.file,
    side: row.side,
    lineNumber: row.lineNumber,
    body: row.body,
    createdAt: row.createdAt,
    sentAt: row.sentAt
  }
}

function toTaskEvent(row: TaskEventRow): TaskEvent {
  return {
    id: row.id,
    taskId: row.taskId,
    issueId: row.issueId ?? undefined,
    ...(row.workerId ? { workerId: row.workerId } : {}),
    ts: row.ts,
    stream: row.stream,
    kind: row.kind,
    category: row.category,
    text: row.text,
    ...(row.title ? { title: row.title } : {}),
    ...(row.edits ? { edits: row.edits } : {}),
    ...(row.media?.length ? { media: row.media } : {})
  }
}

/** The row a `Task` writes, with its optional fields collapsed back to null. */
function toTaskRow(task: Task): typeof tasks.$inferInsert {
  return {
    ...withoutDerived(task),
    projectId: task.projectId ?? null,
    crewPattern: task.crewPattern ?? null,
    checkoutMode: task.checkoutMode ?? 'worktree',
    kind: task.kind ?? 'task',
    parentTaskId: task.parentTaskId ?? null,
    startBase: task.startBase ?? null,
    expectedFiles: task.expectedFiles ?? null,
    reviewPaths: task.reviewPaths ?? null,
    titlePending: task.titlePending ?? null,
    model: task.model ?? null,
    endedAt: task.endedAt ?? null,
    workingTimeMs: task.workingTimeMs ?? 0,
    workingStartedAt: task.workingStartedAt ?? null,
    reviewedAt: task.reviewedAt ?? null,
    reviewState: task.reviewState ?? null,
    triage: task.triage ?? null,
    settledAt: task.settledAt ?? null,
    unarchivedAt: task.unarchivedAt ?? null,
    interactedAt: task.interactedAt ?? null,
    exitCode: task.exitCode ?? null,
    error: task.error ?? null,
    baseBranch: task.baseBranch ?? null,
    branchName: task.branchName ?? null,
    baseCommit: task.baseCommit ?? null,
    headCommit: task.headCommit ?? null,
    pushedCommit: task.pushedCommit ?? null,
    shippedCommit: task.shippedCommit ?? null,
    shippedHead: task.shippedHead ?? null,
    shippedBranch: task.shippedBranch ?? null,
    deliveryError: task.deliveryError ?? null,
    mergeConflict: task.mergeConflict ?? null,
    contextUsed: task.contextUsed ?? null,
    contextSize: task.contextSize ?? null,
    contextCompactionError: task.contextCompactionError ?? null,
    sessionId: task.sessionId ?? null,
    origin: task.origin ?? null,
    sessionNotes: task.sessionNotes ?? null,
    sessionQuestions: task.sessionQuestions?.length ? task.sessionQuestions : null,
    sessionTurns: task.sessionTurns ?? 0,
    promptQueue: task.promptQueue?.length ? task.promptQueue : null
  }
}

export interface StoreOptions {
  /**
   * Where the generated migrations live. The caller resolves it because the
   * folder sits beside the source in development and inside the app bundle in
   * a packaged build.
   */
  migrationsFolder: string
}

export const CREW_WORKER_RESTART_ERROR = 'Interrupted by app restart. Send a follow-up to continue.'

export class Store {
  readonly dataDirectory: string
  private readonly temporaryDirectory: boolean
  private readonly configFile: string
  private config: RootConfig
  private readonly storage: WorkspaceStorage
  private readonly initializedWorkspaces = new Set<string>()
  private activityDepth = 0
  private closed = false
  private readonly activityListeners = new Set<() => void>()
  private readonly backgroundJobs = new Map<string, string[]>()
  private readonly workspaceOpenedListeners = new Set<(workspaceId: string) => void>()
  private readonly taskResultNoticeListeners = new Set<(change: TaskResultNoticeChange) => void>()
  private readonly pendingTaskResultNoticeChanges: TaskResultNoticeChange[] = []

  /** Observe committed task/issue state and settings that control task activity. */
  subscribeActivity(listener: () => void): () => void {
    this.activityListeners.add(listener)
    return () => { this.activityListeners.delete(listener) }
  }

  /** Live turn state, so it stays in memory and ends with this process. */
  setBackgroundJobs(taskId: string, jobs: string[]): void {
    if (jobs.length) this.backgroundJobs.set(taskId, jobs)
    else this.backgroundJobs.delete(taskId)
  }

  private withBackgroundJobs(task: Task): Task {
    const backgroundJobs = this.backgroundJobs.get(task.id)
    return backgroundJobs ? { ...task, backgroundJobs } : task
  }

  /** Also publish after transient execution guards clear without a database write. */
  activityChanged(): void {
    if (this.activityDepth) return
    for (const listener of this.activityListeners) {
      try { listener() } catch (error) { console.warn('Store activity listener failed:', error) }
    }
  }

  subscribeTaskResultNotices(listener: (change: TaskResultNoticeChange) => void): () => void {
    this.taskResultNoticeListeners.add(listener)
    return () => { this.taskResultNoticeListeners.delete(listener) }
  }

  private taskResultNoticeChanged(change: TaskResultNoticeChange): void {
    if (this.activityDepth) {
      this.pendingTaskResultNoticeChanges.push(change)
      return
    }
    for (const listener of this.taskResultNoticeListeners) {
      try { listener(change) } catch (error) { console.warn('Task result notice listener failed:', error) }
    }
  }

  private flushTaskResultNoticeChanges(): void {
    const changes = this.pendingTaskResultNoticeChanges.splice(0)
    for (const change of changes) this.taskResultNoticeChanged(change)
  }

  hasRunningTasks(workspaceId?: string): boolean {
    return this.getTasks(workspaceId).some((task) => task.status === 'running')
  }

  readonly taskImages: TaskImageStorage
  readonly taskAttachments: TaskAttachmentStorage
  readonly taskMedia: TaskMediaStorage

  constructor(configFile: string, options: StoreOptions) {
    this.temporaryDirectory = configFile === ':memory:'
    this.dataDirectory = this.temporaryDirectory ? mkdtempSync(join(tmpdir(), 'anvil-store-')) : dirname(configFile)
    this.taskImages = new TaskImageStorage((taskId) => {
      const task = this.getTask(taskId)
      const workspaceId = task?.workspaceId ?? this.getActiveWorkspace().id
      return join(this.getWorkspaceDirectory(workspaceId), 'anvil.db.images')
    })
    this.taskAttachments = new TaskAttachmentStorage((taskId) => {
      const task = this.getTask(taskId)
      const workspaceId = task?.workspaceId ?? this.getActiveWorkspace().id
      return join(this.getWorkspaceDirectory(workspaceId), 'task-attachments')
    })
    this.taskMedia = new TaskMediaStorage((taskId) => {
      const task = this.getTask(taskId)
      const workspaceId = task?.workspaceId ?? this.getActiveWorkspace().id
      return join(this.getWorkspaceDirectory(workspaceId), 'task-media')
    })
    this.configFile = this.temporaryDirectory ? join(this.dataDirectory, 'config.json') : configFile
    if (existsSync(this.configFile)) {
      this.config = readRootConfig(this.configFile)
    } else {
      this.config = {
        version: 1,
        workspaces: [{ id: DEFAULT_WORKSPACE_ID, name: 'Default', createdAt: Date.now() }],
        activeWorkspaceId: DEFAULT_WORKSPACE_ID
      }
    }
    this.storage = new WorkspaceStorage(
      options.migrationsFolder,
      (id) => this.getWorkspaceDirectory(id),
      (id) => this.requireWorkspace(id)
    )
    try {
      this.workspaceConnection(this.getActiveWorkspace().id)
      writeRootConfig(this.configFile, this.config)
    } catch (error) {
      this.storage.close()
      throw error
    }
  }

  private seedWorkspace(workspaceId: string, db: AnvilDatabase): void {
    db.insert(settings).values(
      SETTING_KEYS.map((key) => ({ workspaceId, key, value: encodeSetting(key, DEFAULT_SETTINGS[key]) }))
    ).onConflictDoNothing().run()
    db.insert(workspacePreferences).values({
      workspaceId,
      composer: { agentId: '', modelsByAgent: {}, reasoningByAgentModel: {} },
      lastProjectId: null
    }).onConflictDoNothing().run()
  }

  getWorkspaces(): Workspace[] {
    return structuredClone(this.config.workspaces).sort((a, b) => a.createdAt - b.createdAt || a.id.localeCompare(b.id))
  }

  /** Background work spans workspaces already used during this app session. */
  onWorkspaceOpened(listener: (workspaceId: string) => void): () => void {
    this.workspaceOpenedListeners.add(listener)
    return () => this.workspaceOpenedListeners.delete(listener)
  }

  getOpenedWorkspaces(): Workspace[] {
    return this.getWorkspaces().filter((workspace) => this.initializedWorkspaces.has(workspace.id))
  }

  private requireWorkspace(id: string): Workspace {
    const workspace = this.getWorkspaces().find((entry) => entry.id === id)
    if (!workspace) throw new Error('Workspace not found')
    return workspace
  }

  private saveConfig(config: RootConfig): void {
    writeRootConfig(this.configFile, config)
    this.config = config
  }

  createWorkspace(name: string): Workspace {
    const normalized = normalizeWorkspaceName(name)
    if (this.getWorkspaces().some((workspace) => workspace.name.toLowerCase() === normalized.nameKey)) {
      throw new Error('A workspace with that name already exists')
    }
    const directory = join(this.dataDirectory, 'workspaces', normalized.name)
    if (existsSync(directory)) throw new Error('The workspace destination folder already exists')
    const workspace = { id: randomUUID(), name: normalized.name, createdAt: Date.now() }
    const previous = this.config
    this.config = { ...previous, workspaces: [...previous.workspaces, workspace] }
    try {
      this.workspaceConnection(workspace.id)
      this.saveConfig(this.config)
    } catch (error) {
      this.config = previous
      this.initializedWorkspaces.delete(workspace.id)
      this.storage.closeWorkspace(workspace.id)
      rmSync(directory, { recursive: true, force: true })
      throw error
    }
    return { ...workspace }
  }

  renameWorkspace(id: string, name: string): Workspace {
    this.requireWorkspace(id)
    const normalized = normalizeWorkspaceName(name)
    const duplicate = this.getWorkspaces().find((workspace) => workspace.name.toLowerCase() === normalized.nameKey)
    if (duplicate && duplicate.id !== id) throw new Error('A workspace with that name already exists')
    if (this.hasRunningTasks(id)) throw new Error('Wait for running tasks in this workspace to finish before renaming it')
    const previous = this.getWorkspaceDirectory(id)
    const directory = join(this.dataDirectory, 'workspaces', normalized.name)
    this.storage.closeWorkspace(id)
    moveWorkspaceDirectory(previous, directory)
    try {
      this.saveConfig({ ...this.config, workspaces: this.config.workspaces.map((workspace) =>
        workspace.id === id ? { ...workspace, name: normalized.name } : workspace) })
    } catch (error) {
      moveWorkspaceDirectory(directory, previous)
      throw error
    }
    relocateTaskPaths(this.storage.open(id).sqlite, previous, directory)
    return this.requireWorkspace(id)
  }

  removeWorkspace(id: string): Workspace {
    this.requireWorkspace(id)
    if (this.config.workspaces.length === 1) throw new Error('Anvil must have at least one workspace')
    if (this.hasRunningTasks(id)) throw new Error('Wait for running tasks in this workspace to finish before deleting it')
    const workspaces = this.config.workspaces.filter((workspace) => workspace.id !== id)
    const activeWorkspaceId = this.config.activeWorkspaceId === id ? workspaces[0]!.id : this.config.activeWorkspaceId
    if (activeWorkspaceId !== this.config.activeWorkspaceId) this.workspaceConnection(activeWorkspaceId)
    this.saveConfig({ ...this.config, workspaces, activeWorkspaceId })
    this.storage.closeWorkspace(id)
    this.initializedWorkspaces.delete(id)
    this.activityChanged()
    return this.getActiveWorkspace()
  }

  getActiveWorkspace(): Workspace {
    return this.requireWorkspace(this.config.activeWorkspaceId)
  }

  selectWorkspace(id: string): Workspace {
    const workspace = this.requireWorkspace(id)
    this.workspaceConnection(id)
    this.saveConfig({ ...this.config, activeWorkspaceId: id })
    this.activityChanged()
    return workspace
  }

  /** Workspace IDs own records; the user-visible name owns the folder. */
  getWorkspaceDirectory(workspaceId: string): string {
    const workspace = this.requireWorkspace(workspaceId)
    const normalized = normalizeWorkspaceName(workspace.name)
    return resolveWorkspaceDirectory(this.dataDirectory, normalized.name)
  }

  getWorkspacePreferences(workspaceId = this.getActiveWorkspace().id): WorkspacePreferences {
    const db = this.workspaceConnection(workspaceId).db
    this.requireWorkspace(workspaceId)
    const row = db.select().from(workspacePreferences).where(eq(workspacePreferences.workspaceId, workspaceId)).get()!
    const composer = structuredClone(row.composer)
    if (composer.agentId && !getAgent(composer.agentId)) composer.agentId = BUILTIN_AGENTS[0].id
    return { composer, lastProjectId: row.lastProjectId }
  }

  setWorkspacePreferences(next: Partial<WorkspacePreferences>, workspaceId = this.getActiveWorkspace().id): WorkspacePreferences {
    const db = this.workspaceConnection(workspaceId).db
    this.requireWorkspace(workspaceId)
    if (next.composer !== undefined) this.validateComposerPreferences(next.composer)
    if (next.composer === undefined && next.lastProjectId === undefined) return this.getWorkspacePreferences(workspaceId)
    return sqliteTransaction(db.$client, () => {
      db.update(workspacePreferences).set({
        ...(next.composer === undefined ? {} : { composer: structuredClone(next.composer) }),
        ...(next.lastProjectId === undefined ? {} : { lastProjectId: next.lastProjectId })
      }).where(eq(workspacePreferences.workspaceId, workspaceId)).run()
      return this.getWorkspacePreferences(workspaceId)
    }, 'immediate')
  }

  private validateComposerPreferences(composer: ComposerPreferences): void {
    const stringRecord = (value: unknown): boolean => Boolean(value && typeof value === 'object' &&
      !Array.isArray(value) && Object.values(value).every((entry) => typeof entry === 'string'))
    if (!composer || typeof composer.agentId !== 'string' || !stringRecord(composer.modelsByAgent) ||
        !stringRecord(composer.reasoningByAgentModel)) {
      throw new Error('Invalid composer preferences')
    }
  }

  /** A task cannot outlive the app, so anything still 'running' died with it. */
  private recoverInterruptedTasks(workspaceId: string): void {
    for (const task of this.getTasks(workspaceId)) {
      if (task.status === 'running' && task.deliveryStatus === 'preparing' && task.factoryRun?.dependsOn?.length && !task.branchName) continue
      if (task.status === 'running' && task.deliveryStatus === 'preparing' && this.getTaskExecution(task.id)?.budgetQueued) continue
      const unfinishedDelivery = ['preparing', 'working', 'finalizing', 'did_not_commit'].includes(task.deliveryStatus)
      if (task.status !== 'running' && !unfinishedDelivery) continue
      // Old versions used cancellation for shutdown too. An unfinished delivery
      // without an explicit Stop event is recoverable after restart.
      const stoppedByUser = task.status === 'cancelled' && this.hasUserStopEvent(task.id)
      this.updateTask(task.id, {
        status: stoppedByUser ? 'cancelled' : 'pending',
        deliveryStatus: task.deliveryStatus === 'unavailable' ? 'unavailable' : 'agent_failed',
        error: stoppedByUser ? task.error : 'Interrupted by app restart',
        deliveryError: 'The agent was interrupted before Git delivery completed.',
        endedAt: task.endedAt ?? Date.now()
      })
    }
  }

  linkPullRequest(taskId: string, link: Omit<PullRequestMerged, 'mergedAt'>): void {
    const db = this.taskConnection(taskId).db
    db.insert(schema.taskPullRequests).values({ ...link, taskId, repository: link.repository.toLowerCase() })
      .onConflictDoUpdate({ target: schema.taskPullRequests.taskId, set: { ...link, repository: link.repository.toLowerCase() } }).run()
  }

  getPullRequestsToRefresh(workspaceId?: string): (Omit<PullRequestMerged, 'mergedAt'> & { taskId: string })[] {
    if (workspaceId === undefined) return this.getOpenedWorkspaces().flatMap((workspace) => this.getPullRequestsToRefresh(workspace.id))
    const db = this.workspaceConnection(workspaceId).db
    return db.select().from(schema.taskPullRequests).all().filter((link) => {
      const task = this.getTask(link.taskId)
      return task?.status === 'succeeded' && task.deliveryStatus === 'reviewable' && task.headCommit === link.headSha
    })
  }

  approveMergedPullRequest(event: PullRequestMerged, workspaceId?: string): Task[] {
    if (workspaceId === undefined) return this.getOpenedWorkspaces().flatMap((workspace) => this.approveMergedPullRequest(event, workspace.id))
    const db = this.workspaceConnection(workspaceId).db
    return sqliteTransaction(db.$client, () => {
      const links = db.select().from(schema.taskPullRequests).where(and(
        eq(schema.taskPullRequests.repository, event.repository.toLowerCase()),
        eq(schema.taskPullRequests.number, event.number)
      )).all()
      const updated: Task[] = []
      for (const link of links) {
        const task = this.getTask(link.taskId)
        if (!task || task.status !== 'succeeded' || task.deliveryStatus !== 'reviewable' ||
          task.headCommit !== link.headSha || event.headSha !== link.headSha ||
          event.sourceBranch !== link.sourceBranch || event.targetBranch !== link.targetBranch) continue
        const approved = this.updateTask(task.id, { deliveryStatus: 'approved', reviewedAt: Date.now() })
        if (approved) updated.push(approved)
      }
      return updated
    }, 'immediate')
  }

  getSettings(workspaceId = this.getActiveWorkspace().id): Settings {
    const db = this.workspaceConnection(workspaceId).db
    this.requireWorkspace(workspaceId)
    return db
      .select()
      .from(settings)
      .where(eq(settings.workspaceId, workspaceId))
      .all()
      .reduce<Settings>(
        (current, row) => {
          if (row.key === 'autoCompactContext' || row.key === 'caffeineMode' || row.key === 'tailscaleHttps') current[row.key] = row.value === 'true'
          else if (row.key === 'chatLinkBrowser') current.chatLinkBrowser = row.value === 'system' ? 'system' : 'anvil'
          else if (row.key === 'overviewBackgroundMode') current.overviewBackgroundMode = row.value === 'image' ? 'image' : 'color'
          else if (row.key === 'overviewBackgroundColor') current.overviewBackgroundColor = OVERVIEW_COLOR_PATTERN.test(row.value) ? row.value : DEFAULT_OVERVIEW_COLOR
          else if (row.key === 'overviewWallpaperId') current.overviewWallpaperId = isWallpaperId(row.value) ? row.value : null
          else if (row.key === 'contextCompactionThreshold') current.contextCompactionThreshold = Number(row.value) >= 1 && Number(row.value) <= 100 ? Number(row.value) : 75
          else if (row.key === 'shippedArchiveMinutes') current.shippedArchiveMinutes = isShippedArchiveMinutes(Number(row.value)) ? Number(row.value) : DEFAULT_SHIPPED_ARCHIVE_MINUTES
          else if (row.key === 'tailscaleHttpsPort') current.tailscaleHttpsPort = isTcpPort(Number(row.value)) ? Number(row.value) : 443
          else if (row.key === 'fontSize') current.fontSize = normalizeFontSize(Number(row.value))
          else if (row.key === 'keybindings') current.keybindings = decodeKeybindings(row.value)
          else if (row.key === 'diffThemes') current.diffThemes = decodeDiffThemes(row.value)
          else if (row.key === 'crewDefaults') current.crewDefaults = decodeCrewDefaults(row.value)
          else if (row.key === 'defaultAgentId' || row.key === 'defaultModel') {
            current[row.key] = row.value
          }
          return current
        },
        structuredClone(DEFAULT_SETTINGS)
      )
  }

  setSettings(next: Partial<Settings>, workspaceId = this.getActiveWorkspace().id): Settings {
    const db = this.workspaceConnection(workspaceId).db
    this.requireWorkspace(workspaceId)
    if (next.chatLinkBrowser !== undefined && next.chatLinkBrowser !== 'anvil' && next.chatLinkBrowser !== 'system') throw new Error('Invalid browser for chat links')
    if (next.autoCompactContext !== undefined && typeof next.autoCompactContext !== 'boolean') throw new Error('Auto-compaction must be a boolean')
    if (next.tailscaleHttps !== undefined && typeof next.tailscaleHttps !== 'boolean') throw new Error('Tailscale HTTPS must be a boolean')
    if (next.tailscaleHttpsPort !== undefined && !isTcpPort(next.tailscaleHttpsPort)) throw new Error('Tailscale HTTPS port must be an integer from 1 to 65535')
    if (next.contextCompactionThreshold !== undefined && (!Number.isInteger(next.contextCompactionThreshold) || next.contextCompactionThreshold < 1 || next.contextCompactionThreshold > 100)) throw new Error('Context threshold must be an integer from 1 to 100')
    if (next.shippedArchiveMinutes !== undefined && !isShippedArchiveMinutes(next.shippedArchiveMinutes)) throw new Error('The archive delay must be a whole number of minutes, up to 30 days')
    if (next.diffThemes !== undefined && (!next.diffThemes || typeof next.diffThemes !== 'object' || !isDiffThemeName(next.diffThemes.dark) || !isDiffThemeName(next.diffThemes.light))) throw new Error('Diff themes must name a dark and a light theme')
    const rows = SETTING_KEYS.filter((key) => next[key] !== undefined).map((key) => ({
      workspaceId,
      key,
      value: encodeSetting(key, next[key]!)
    }))
    if (rows.length) {
      sqliteTransaction(db.$client, () => {
        for (const row of rows) {
          db.insert(settings)
            .values(row)
            .onConflictDoUpdate({ target: [settings.workspaceId, settings.key], set: { value: row.value } })
            .run()
        }
      }, 'immediate')
    }
    if (next.caffeineMode !== undefined) this.activityChanged()
    return this.getSettings(workspaceId)
  }

  getProjects(workspaceId = this.getActiveWorkspace().id): Project[] {
    const db = this.workspaceConnection(workspaceId).db
    return db.select().from(projects).orderBy(asc(projects.createdAt)).all().map(toProject)
  }

  addProject(project: Project, workspaceId = this.getActiveWorkspace().id): Project {
    const db = this.workspaceConnection(workspaceId).db
    db.insert(projects).values(project).onConflictDoNothing().run()
    // The insert is a no-op when the path is already tracked, so the stored row
    // is the answer either way.
    const row = db.select().from(projects).where(eq(projects.path, project.path)).get()!
    return toProject(row)
  }

  removeProject(id: string, workspaceId = this.getActiveWorkspace().id): void {
    if (this.getTasks(workspaceId).some((task) => task.projectId === id &&
      (task.deliveryStatus === 'merge_conflict' || task.mergeConflict))) {
      throw new Error('Abort the paused task merge before removing this project')
    }
    const db = this.workspaceConnection(workspaceId).db
    const notices = db.select().from(taskResultNotices).where(eq(taskResultNotices.projectId, id)).all().map(toTaskResultNotice)
    for (const task of this.getTasks(workspaceId)) {
      if (task.projectId === id) {
        this.taskImages.remove(task.id)
        this.taskAttachments.remove(task.id)
        this.taskMedia.remove(task.id)
        removeTaskGitConfig(this.getWorkspaceDirectory(workspaceId), task.id)
      }
    }
    db.delete(projects).where(eq(projects.id, id)).run()
    for (const notice of notices) this.taskResultNoticeChanged({
      workspaceId: notice.workspaceId, projectId: notice.projectId, noticeId: notice.id
    })
    this.activityChanged()
  }

  updateProject(
    id: string,
    patch: Partial<Pick<Project, 'monthlyTokenLimit' | 'monthlyCostLimitUsd' | 'finishOnPush' | 'shipPushes' | 'autoShip' | 'autoSetup' | 'worktreeProfile'>> & { checkCommand?: string | null; setupCommand?: string | null; shipBranch?: string | null },
    workspaceId = this.getActiveWorkspace().id
  ): Project | undefined {
    const db = this.workspaceConnection(workspaceId).db
    if (patch.monthlyTokenLimit === undefined && patch.monthlyCostLimitUsd === undefined && patch.finishOnPush === undefined &&
      patch.shipPushes === undefined && patch.checkCommand === undefined && patch.autoShip === undefined &&
      patch.worktreeProfile === undefined && patch.setupCommand === undefined && patch.autoSetup === undefined && patch.shipBranch === undefined) {
      return this.getProjects(workspaceId).find((project) => project.id === id)
    }
    db.update(projects).set({
      monthlyTokenLimit: patch.monthlyTokenLimit,
      monthlyCostLimitUsd: patch.monthlyCostLimitUsd,
      finishOnPush: patch.finishOnPush,
      shipPushes: patch.shipPushes,
      checkCommand: patch.checkCommand === undefined ? undefined : patch.checkCommand?.trim() || null,
      setupCommand: patch.setupCommand === undefined ? undefined : patch.setupCommand?.trim() || null,
      autoSetup: patch.autoSetup,
      worktreeProfile: patch.worktreeProfile,
      autoShip: patch.autoShip,
      shipBranch: patch.shipBranch === undefined ? undefined : patch.shipBranch?.trim() || null
    }).where(eq(projects.id, id)).run()
    const row = db.select().from(projects).where(eq(projects.id, id)).get()
    return row ? toProject(row) : undefined
  }

  getAnalytics(range: AnalyticsRange): WorkspaceAnalytics {
    const workspaceId = this.getActiveWorkspace().id
    const db = this.workspaceConnection(workspaceId).db
    const scope = and(
      eq(tasks.workspaceId, workspaceId),
      isNull(tasks.designId),
      gte(tasks.startedAt, range.startAt),
      lt(tasks.startedAt, range.endAt)
    )
    const groupedTotals = () => ({
      taskCount: sql<number>`count(*)`.mapWith(Number),
      totalTokens: sql<number>`coalesce(sum(${tasks.totalTokens}), 0)`.mapWith(Number),
      reportedCostUsd: sql<number>`coalesce(sum(${tasks.costUsd}), 0)`.mapWith(Number)
    })
    const totals = db.select({
      taskCount: sql<number>`count(*)`.mapWith(Number),
      inputTokens: sql<number>`coalesce(sum(${tasks.inputTokens}), 0)`.mapWith(Number),
      outputTokens: sql<number>`coalesce(sum(${tasks.outputTokens}), 0)`.mapWith(Number),
      cachedTokens: sql<number>`coalesce(sum(${tasks.cachedTokens}), 0)`.mapWith(Number),
      totalTokens: sql<number>`coalesce(sum(${tasks.totalTokens}), 0)`.mapWith(Number),
      reportedCostUsd: sql<number>`coalesce(sum(${tasks.costUsd}), 0)`.mapWith(Number),
      reportedCostTaskCount: sql<number>`coalesce(sum(case when ${tasks.costUsd} is not null then 1 else 0 end), 0)`.mapWith(Number),
      successfulTaskCount: sql<number>`coalesce(sum(case when ${tasks.status} = 'succeeded' then 1 else 0 end), 0)`.mapWith(Number),
      completedTaskCount: sql<number>`coalesce(sum(case when ${tasks.status} in ('succeeded', 'failed', 'cancelled') then 1 else 0 end), 0)`.mapWith(Number),
      workingTimeMs: sql<number>`coalesce(sum(${tasks.workingTimeMs}), 0)`.mapWith(Number),
      filesChanged: sql<number>`coalesce(sum(${tasks.filesChanged}), 0)`.mapWith(Number),
      additions: sql<number>`coalesce(sum(${tasks.additions}), 0)`.mapWith(Number),
      deletions: sql<number>`coalesce(sum(${tasks.deletions}), 0)`.mapWith(Number)
    }).from(tasks).where(scope).get()
    const toBreakdown = (row: {
      key: string
      label: string
      taskCount: number
      totalTokens: number
      reportedCostUsd: number
    }): AnalyticsBreakdown => ({ ...row })
    const recorded = db.select({
      taskId: taskTurnUsage.taskId,
      tokens: sql<number>`sum(${taskTurnUsage.totalTokens})`.as('recorded_tokens')
    }).from(taskTurnUsage).groupBy(taskTurnUsage.taskId).as('recorded')
    const attributed = db.select({
      id: tasks.id,
      provider: sql<string>`coalesce(${taskTurnUsage.agentId}, ${tasks.agentId})`.as('provider'),
      agentLabel: tasks.agentLabel,
      model: sql<string | null>`case when ${taskTurnUsage.id} is null then ${tasks.model} else ${taskTurnUsage.model} end`.as('used_model'),
      tokens: sql<number>`coalesce(${taskTurnUsage.totalTokens}, ${tasks.totalTokens})`.as('used_tokens'),
      cost: sql<number>`case when ${taskTurnUsage.id} is null then ${tasks.costUsd} else ${taskTurnUsage.costUsd} end`.as('used_cost')
    }).from(tasks)
      .leftJoin(recorded, and(eq(recorded.taskId, tasks.id), eq(recorded.tokens, tasks.totalTokens)))
      .leftJoin(taskTurnUsage, eq(taskTurnUsage.taskId, recorded.taskId))
      .where(scope).as('attributed')
    const usageTotals = {
      taskCount: sql<number>`count(distinct ${attributed.id})`.mapWith(Number),
      totalTokens: sql<number>`sum(${attributed.tokens})`.mapWith(Number),
      reportedCostUsd: sql<number>`coalesce(sum(${attributed.cost}), 0)`.mapWith(Number)
    }
    const providers = db.select({
      key: attributed.provider,
      label: sql<string>`min(${attributed.agentLabel})`,
      ...usageTotals
    }).from(attributed).groupBy(attributed.provider).all()
      .map(row => ({ ...row, label: getAgent(row.key)?.label ?? row.label })).sort(compareAnalyticsBreakdown)
    const models = db.select({
      key: attributed.model,
      label: attributed.model,
      agentId: sql<string | null>`case when count(distinct ${attributed.provider}) = 1 then min(${attributed.provider}) else null end`,
      ...usageTotals
    }).from(attributed).where(and(isNotNull(attributed.model), sql`trim(${attributed.model}) <> ''`))
      .groupBy(attributed.model).all()
      .filter((row): row is typeof row & { key: string; label: string } => row.key !== null && row.label !== null)
      .map(({ agentId, ...row }) => ({ ...toBreakdown(row), ...(agentId ? { agentId } : {}) }))
      .sort(compareAnalyticsBreakdown)
    const statuses = db.select({
      key: tasks.status,
      label: tasks.status,
      ...groupedTotals()
    }).from(tasks).where(scope).groupBy(tasks.status).all()
      .map(toBreakdown).sort(compareAnalyticsBreakdown)
    const projectBreakdown = db.select({
      key: sql<string>`coalesce(${tasks.projectId}, 'no-project')`,
      label: sql<string>`coalesce(${projects.name}, 'No project')`,
      ...groupedTotals()
    }).from(tasks).leftJoin(projects, eq(tasks.projectId, projects.id)).where(scope)
      .groupBy(tasks.projectId, projects.name).all()
      .map(toBreakdown).sort(compareAnalyticsBreakdown)
    const dailyByDate = new Map<string, AnalyticsDailyPoint>()
    const dailyRows = db.select({
      startedAt: tasks.startedAt,
      inputTokens: tasks.inputTokens,
      outputTokens: tasks.outputTokens,
      cachedTokens: tasks.cachedTokens,
      totalTokens: tasks.totalTokens,
      costUsd: tasks.costUsd,
      status: tasks.status,
      workingTimeMs: tasks.workingTimeMs,
      filesChanged: tasks.filesChanged,
      additions: tasks.additions,
      deletions: tasks.deletions
    }).from(tasks).where(scope).orderBy(asc(tasks.startedAt)).all()
    for (const row of dailyRows) {
      const date = analyticsDate(row.startedAt)
      let point = dailyByDate.get(date)
      if (!point) {
        point = {
          date,
          inputTokens: 0,
          outputTokens: 0,
          cachedTokens: 0,
          totalTokens: 0,
          reportedCostUsd: 0,
          taskCount: 0,
          statusCounts: emptyAnalyticsStatusCounts(),
          workingTimeMs: 0,
          filesChanged: 0,
          additions: 0,
          deletions: 0
        }
        dailyByDate.set(date, point)
      }
      point.inputTokens += row.inputTokens
      point.outputTokens += row.outputTokens
      point.cachedTokens += row.cachedTokens
      point.totalTokens += row.totalTokens
      point.reportedCostUsd += row.costUsd ?? 0
      point.taskCount += 1
      point.statusCounts[row.status] += 1
      point.workingTimeMs += row.workingTimeMs
      point.filesChanged += row.filesChanged
      point.additions += row.additions
      point.deletions += row.deletions
    }
    const statusCounts = Object.fromEntries(
      ANALYTICS_TASK_STATUSES.map((status) => [status, statuses.find((entry) => entry.key === status)?.taskCount ?? 0])
    ) as Record<TaskStatus, number>
    const taskCount = totals?.taskCount ?? 0
    const completedTaskCount = totals?.completedTaskCount ?? 0
    const successfulTaskCount = totals?.successfulTaskCount ?? 0
    const workingTimeMs = totals?.workingTimeMs ?? 0
    return {
      range: { ...range },
      daily: [...dailyByDate.values()],
      tokens: {
        input: totals?.inputTokens ?? 0,
        output: totals?.outputTokens ?? 0,
        cached: totals?.cachedTokens ?? 0,
        total: totals?.totalTokens ?? 0
      },
      cost: {
        reportedUsd: totals?.reportedCostUsd ?? 0,
        reportedTaskCount: totals?.reportedCostTaskCount ?? 0,
        unreportedTaskCount: taskCount - (totals?.reportedCostTaskCount ?? 0)
      },
      tasks: {
        total: taskCount,
        completed: completedTaskCount,
        successful: successfulTaskCount,
        successRate: completedTaskCount ? successfulTaskCount / completedTaskCount : null,
        statusCounts
      },
      favoriteModel: analyticsFavorite(models),
      favoriteProvider: analyticsFavorite(providers),
      timing: {
        workingTimeMs,
        averageWorkingTimeMs: taskCount ? workingTimeMs / taskCount : 0
      },
      codeChanges: {
        filesChanged: totals?.filesChanged ?? 0,
        additions: totals?.additions ?? 0,
        deletions: totals?.deletions ?? 0
      },
      breakdowns: { providers, models, statuses, projects: projectBreakdown }
    }
  }

  preparingTaskIds(): string[] {
    return this.getOpenedWorkspaces().flatMap(workspace => {
      const db = this.storage.open(workspace.id).db
      return db.select({ id: tasks.id }).from(tasks).where(and(
        isNull(tasks.designId), eq(tasks.status, 'running'), eq(tasks.deliveryStatus, 'preparing'),
        isNull(tasks.branchName), isNull(tasks.sessionId)
      )).orderBy(asc(tasks.startedAt)).all().map(row => row.id)
    })
  }

  getTasks(workspaceId?: string): Task[] {
    if (workspaceId === undefined) {
      return this.getOpenedWorkspaces().flatMap((workspace) => this.getTasks(workspace.id)).sort((a, b) => b.startedAt - a.startedAt)
    }
    const db = this.workspaceConnection(workspaceId).db
    const pullRequests = new Map(db.select().from(schema.taskPullRequests).all().map((link) => [link.taskId, link]))
    const executions = new Map(db.select().from(schema.taskExecutions).all().map((row) => [row.taskId, row.state]))
    const rows = db.select().from(tasks).where(isNull(tasks.designId)).orderBy(desc(tasks.startedAt)).all()
    const sessionIds = rows.filter((row) => row.kind === 'session').map((row) => row.id)
    const summaries = new Map<string, string | null>(sessionIds.length
      ? db.select({ taskId: taskReports.taskId, summary: taskReports.summary }).from(taskReports)
        .where(inArray(taskReports.taskId, sessionIds)).all().map((report) => [report.taskId, report.summary])
      : [])
    const unpriced = new Map(rows.some(row => row.costUsd !== null)
      ? unpricedUsage(db).map(item => [item.taskId, item.tokens])
      : [])
    return rows.map((row) => {
      const task = toTask(row)
      const unpricedTokens = unpriced.get(row.id)
      if (task.costUsd !== null && unpricedTokens) task.unpricedTokens = unpricedTokens
      const execution = withExecutionSettings(task, executions.get(row.id))
      return this.withBackgroundJobs(withLastMessage(withCurrentPullRequest(execution, pullRequests.get(row.id)), summaries.get(row.id)))
    })
  }

  private withSessionMessage(db: AnvilDatabase, task: Task): Task {
    task = this.withBackgroundJobs(task)
    if (task.costUsd !== null && task.totalTokens) {
      const unpricedTokens = unpricedUsage(db, task.id)[0]?.tokens
      if (unpricedTokens) task = { ...task, unpricedTokens }
    }
    if (!isSessionTask(task)) return task
    const report = db.select({ summary: taskReports.summary }).from(taskReports).where(eq(taskReports.taskId, task.id)).get()
    return withLastMessage(task, report?.summary)
  }

  getTaskResultNotices(workspaceId = this.getActiveWorkspace().id): TaskResultNotice[] {
    const db = this.workspaceConnection(workspaceId).db
    return db.select().from(taskResultNotices).where(eq(taskResultNotices.workspaceId, workspaceId))
      .orderBy(desc(taskResultNotices.createdAt), desc(taskResultNotices.resultVersion)).all().map(toTaskResultNotice)
  }

  getProjectTaskResultNotices(projectId: string, workspaceId = this.getActiveWorkspace().id): TaskResultNotice[] {
    const db = this.workspaceConnection(workspaceId).db
    return db.select().from(taskResultNotices).where(and(
      eq(taskResultNotices.workspaceId, workspaceId), eq(taskResultNotices.projectId, projectId)
    )).orderBy(desc(taskResultNotices.createdAt), desc(taskResultNotices.resultVersion)).all().map(toTaskResultNotice)
  }

  markTaskResultNoticeSeen(id: string, workspaceId = this.getActiveWorkspace().id, now = Date.now()): TaskResultNotice {
    const db = this.workspaceConnection(workspaceId).db
    const row = db.select().from(taskResultNotices).where(and(
      eq(taskResultNotices.id, id), eq(taskResultNotices.workspaceId, workspaceId)
    )).get()
    if (!row) throw new Error('Task result notice not found')
    if (row.seenAt !== null) return toTaskResultNotice(row)
    db.update(taskResultNotices).set({ seenAt: now }).where(and(
      eq(taskResultNotices.id, id), eq(taskResultNotices.workspaceId, workspaceId)
    )).run()
    const notice = toTaskResultNotice({ ...row, seenAt: now })
    this.taskResultNoticeChanged({ workspaceId, projectId: notice.projectId, noticeId: id, notice })
    return notice
  }

  getBoardCards(workspaceId: string): BoardCard[] {
    const db = this.workspaceConnection(workspaceId).db
    return db.select().from(schema.boardCards).where(eq(schema.boardCards.workspaceId, workspaceId))
      .orderBy(desc(schema.boardCards.createdAt)).all().map(toBoardCard)
  }

  createBoardCard(input: Omit<BoardCard, 'id' | 'createdAt'>): BoardCard {
    const db = this.workspaceConnection(input.workspaceId).db
    const row = { ...input, id: randomUUID(), projectId: input.projectId ?? null, createdAt: Date.now() }
    db.insert(schema.boardCards).values(row).run()
    return toBoardCard(row)
  }

  updateBoardCard(workspaceId: string, id: string, patch: Partial<Pick<BoardCard, 'title' | 'description' | 'status' | 'priority'>> & { projectId?: string | null }): BoardCard {
    const db = this.workspaceConnection(workspaceId).db
    const where = and(eq(schema.boardCards.id, id), eq(schema.boardCards.workspaceId, workspaceId))
    if (Object.keys(patch).length) db.update(schema.boardCards).set(patch).where(where).run()
    const row = db.select().from(schema.boardCards).where(where).get()
    if (!row) throw new Error('Board card not found')
    return toBoardCard(row)
  }

  deleteBoardCard(workspaceId: string, id: string): void {
    const db = this.workspaceConnection(workspaceId).db
    db.delete(schema.boardCards).where(and(eq(schema.boardCards.id, id), eq(schema.boardCards.workspaceId, workspaceId))).run()
  }

  dismissTaskResultNotice(id: string, workspaceId = this.getActiveWorkspace().id, now = Date.now()): TaskResultNotice {
    const db = this.workspaceConnection(workspaceId).db
    const row = db.select().from(taskResultNotices).where(and(
      eq(taskResultNotices.id, id), eq(taskResultNotices.workspaceId, workspaceId)
    )).get()
    if (!row) throw new Error('Task result notice not found')
    if (row.dismissedAt !== null) return toTaskResultNotice(row)
    db.update(taskResultNotices).set({ dismissedAt: now }).where(and(
      eq(taskResultNotices.id, id), eq(taskResultNotices.workspaceId, workspaceId)
    )).run()
    const notice = toTaskResultNotice({ ...row, dismissedAt: now })
    this.taskResultNoticeChanged({ workspaceId, projectId: notice.projectId, noticeId: id, notice })
    return notice
  }

  addTask(task: Omit<Task, 'workspaceId'> & { workspaceId?: string }): Task {
    const ownedTask: Task = {
      ...task,
      checkoutMode: task.checkoutMode ?? (task.projectId === undefined ? 'local' : 'worktree'),
      workspaceId: task.workspaceId ?? this.getActiveWorkspace().id,
      ...advanceTaskWorkingTime({ workingTimeMs: task.workingTimeMs }, isTaskWorking(task), Date.now())
    }
    if ((ownedTask.deliveryStatus === 'merge_conflict') !== (ownedTask.mergeConflict !== undefined)) {
      throw new Error('Merge conflict tasks require matching ownership metadata')
    }
    if (ownedTask.workingStartedAt === undefined) delete ownedTask.workingStartedAt
    const connection = this.workspaceConnection(ownedTask.workspaceId)
    if (this.getTask(ownedTask.id)) throw new Error('Task already exists')
    connection.db.insert(tasks).values(toTaskRow(ownedTask)).run()
    this.activityChanged()
    return ownedTask
  }

  /** Foreign keys cascade to task-owned Anvil issue tracker plans, execution metadata, output, and comments. */
  deleteTaskCascade(taskId: string): void {
    const task = this.getTask(taskId)
    if (!task) return
    if (task.deliveryStatus === 'merge_conflict' || task.mergeConflict) {
      throw new Error('Abort the paused merge before deleting this task')
    }
    const db = this.taskConnection(taskId).db
    const notices = db.select().from(taskResultNotices).where(eq(taskResultNotices.taskId, taskId)).all().map(toTaskResultNotice)
    this.taskImages.remove(taskId)
    this.taskAttachments.remove(taskId)
    this.taskMedia.remove(taskId)
    removeTaskGitConfig(this.getWorkspaceDirectory(task.workspaceId), taskId)
    db.delete(tasks).where(eq(tasks.id, taskId)).run()
    for (const notice of notices) this.taskResultNoticeChanged({
      workspaceId: notice.workspaceId, projectId: notice.projectId, noticeId: notice.id
    })
    this.activityChanged()
  }

  updateTask(id: string, patch: Partial<Omit<Task, 'workspaceId' | 'pullRequest'>>, restoreTiming?: TaskWorkingTime): Task | undefined {
    const current = this.getTask(id)
    if (!current) return undefined
    const db = this.workspaceConnection(current.workspaceId).db
    if ('workspaceId' in patch && patch.workspaceId !== current.workspaceId) {
      throw new Error('Task workspace ownership cannot change')
    }
    const next = {
      ...withoutDerived({ ...current, ...patch }),
      ...(patch.status === 'running' ? { reviewedAt: undefined, settledAt: undefined, unarchivedAt: undefined } : {})
    }
    if (current.status !== next.status || current.deliveryStatus !== next.deliveryStatus ||
      current.endedAt !== next.endedAt || current.startedAt !== next.startedAt || current.error !== next.error ||
      current.deliveryError !== next.deliveryError || current.settledAt !== next.settledAt) next.triage = undefined
    if ((next.deliveryStatus === 'merge_conflict') !== (next.mergeConflict !== undefined)) {
      throw new Error('Merge conflict tasks require matching ownership metadata')
    }
    // Full task snapshots are used by callers; only explicit dispatch rollback
    // may restore a timing snapshot instead of advancing the current measurement.
    const execution = this.getTaskExecution(id)
    Object.assign(next, advanceTaskWorkingTime(restoreTiming ?? current, isTaskWorking(next, execution), Date.now()))
    const noticeChanges = sqliteTransaction(db.$client, () => {
      db.update(tasks).set(toTaskRow(next)).where(eq(tasks.id, id)).run()
      if (!restoreTiming && current.status !== next.status) {
        if (next.status === 'running') this.beginTaskReport(db, id)
        else if (current.status === 'running') this.saveTaskReport(db, id)
      }
      const changes: TaskResultNoticeChange[] = []
      const previousResult = taskResult(current)
      const result = taskResult(next)
      const sameReviewableResult = previousResult?.kind === 'reviewable' && result?.kind === 'reviewable' &&
        previousResult.headCommit === result.headCommit && next.settledAt === undefined
      if (!sameReviewableResult) {
        const stale = db.select().from(taskResultNotices).where(and(
          eq(taskResultNotices.taskId, id), eq(taskResultNotices.kind, 'reviewable'), isNull(taskResultNotices.dismissedAt)
        )).all()
        if (stale.length) {
          const dismissedAt = Date.now()
          db.update(taskResultNotices).set({ dismissedAt }).where(and(
            eq(taskResultNotices.taskId, id), eq(taskResultNotices.kind, 'reviewable'), isNull(taskResultNotices.dismissedAt)
          )).run()
          for (const row of stale) {
            const notice = toTaskResultNotice({ ...row, dismissedAt })
            changes.push({ workspaceId: notice.workspaceId, projectId: notice.projectId, noticeId: notice.id, notice })
          }
        }
      }
      const sameResult = previousResult?.kind === result?.kind && previousResult?.headCommit === result?.headCommit
      if (result && !sameResult) {
        const latest = db.select({ resultVersion: taskResultNotices.resultVersion }).from(taskResultNotices)
          .where(eq(taskResultNotices.taskId, id)).orderBy(desc(taskResultNotices.resultVersion)).limit(1).get()
        const createdAt = Date.now()
        const row: TaskResultNoticeRow = {
          id: randomUUID(), workspaceId: next.workspaceId, projectId: next.projectId ?? null, taskId: next.id,
          resultVersion: (latest?.resultVersion ?? 0) + 1, kind: result.kind,
          headCommit: result.headCommit ?? null, createdAt, seenAt: null,
          dismissedAt: result.kind === 'reviewable' && next.settledAt !== undefined ? createdAt : null
        }
        db.insert(taskResultNotices).values(row).run()
        const notice = toTaskResultNotice(row)
        changes.push({ workspaceId: notice.workspaceId, projectId: notice.projectId, noticeId: notice.id, notice })
      }
      return changes
    }, 'immediate')
    for (const change of noticeChanges) this.taskResultNoticeChanged(change)
    if (current.status !== next.status || current.deliveryStatus !== next.deliveryStatus || current.checks?.status !== next.checks?.status || current.checks?.headCommit !== next.checks?.headCommit) this.activityChanged()
    const link = db.select().from(schema.taskPullRequests).where(eq(schema.taskPullRequests.taskId, id)).get()
    return this.withSessionMessage(db, withCurrentPullRequest(withExecutionSettings(next, execution), link))
  }

  settleTask(id: string, now = Date.now()): Task {
    const task = this.getTask(id)
    if (!task) throw new Error('Task not found')
    if (task.settledAt !== undefined) return task
    if (!canSettleTask(task)) throw new Error('Only successful, reviewed tasks can be settled')
    return this.updateTask(id, { settledAt: now })!
  }

  unarchiveTask(id: string): Task {
    const task = this.getTask(id)
    if (!task) throw new Error('Task not found')
    if (task.settledAt === undefined) return task
    return this.updateTask(id, { settledAt: undefined, unarchivedAt: Date.now() })!
  }

  /** Also called on list/load, so time spent with the app closed counts toward the TTL. */
  settleDueTasks(now = Date.now(), keep: (task: Task) => boolean = () => false): Task[] {
    const delays = new Map(this.getOpenedWorkspaces().map(({ id }) => [id, this.getSettings(id).shippedArchiveMinutes]))
    return this.getTasks().flatMap((task) => {
      const deadline = settlementDeadline(task, delays.get(task.workspaceId))
      return deadline !== undefined && deadline <= now && !keep(task) ? [this.settleTask(task.id, deadline)] : []
    })
  }

  touchShippedTask(id: string, now = Date.now()): Task | undefined {
    const task = this.getTask(id)
    return task && isTaskShipped(task) && task.settledAt === undefined ? this.updateTask(id, { interactedAt: now }) : undefined
  }

  getTask(id: string): Task | undefined {
    for (const workspace of this.getOpenedWorkspaces()) {
      const db = this.storage.open(workspace.id).db
      const row = db.select().from(tasks).where(and(eq(tasks.id, id), isNull(tasks.designId))).get()
      if (row) {
        const link = db.select().from(schema.taskPullRequests).where(eq(schema.taskPullRequests.taskId, id)).get()
        const execution = db.select().from(schema.taskExecutions).where(eq(schema.taskExecutions.taskId, id)).get()?.state
        return this.withSessionMessage(db, withCurrentPullRequest(withExecutionSettings(toTask(row), execution), link))
      }
    }
    return undefined
  }

  /** Every note on a task, drafts and sent alike, oldest first. */
  getComments(taskId: string): TaskComment[] {
    if (!this.getTask(taskId)) return []
    const db = this.taskConnection(taskId).db
    return db
      .select()
      .from(taskComments)
      .where(eq(taskComments.taskId, taskId))
      .orderBy(asc(taskComments.createdAt))
      .all()
      .map(toTaskComment)
  }

  saveTurnUsage(turn: TaskTurnUsage): void {
    if (!this.getTask(turn.taskId)) return
    const { id, ...values } = turn
    this.taskConnection(turn.taskId).db.insert(taskTurnUsage).values(turn)
      .onConflictDoUpdate({ target: taskTurnUsage.id, set: values }).run()
  }

  getTurnUsage(taskId: string): TaskTurnUsage[] {
    if (!this.getTask(taskId)) return []
    return this.taskConnection(taskId).db.select().from(taskTurnUsage)
      .where(eq(taskTurnUsage.taskId, taskId)).orderBy(asc(taskTurnUsage.startedAt)).all()
  }

  addComment(comment: TaskComment): TaskComment {
    const db = this.taskConnection(comment.taskId).db
    db.insert(taskComments).values(comment).run()
    return comment
  }

  removeComment(id: string): void {
    for (const workspace of this.getOpenedWorkspaces()) {
      this.workspaceConnection(workspace.id).db.delete(taskComments).where(eq(taskComments.id, id)).run()
    }
  }

  /** Marks a task's drafts as sent; returns the comments that were pending. */
  markCommentsSent(taskId: string, sentAt: number, commentIds?: string[]): TaskComment[] {
    const db = this.taskConnection(taskId).db
    const pending = this.getComments(taskId).filter((comment) => comment.sentAt === null && (!commentIds || commentIds.includes(comment.id)))
    if (!pending.length) return []
    db
      .update(taskComments)
      .set({ sentAt })
      .where(
        and(
          eq(taskComments.taskId, taskId),
          isNull(taskComments.sentAt),
          inArray(
            taskComments.id,
            pending.map((comment) => comment.id)
          )
        )
      )
      .run()
    return pending.map((comment) => ({ ...comment, sentAt }))
  }

  appendEvent(event: TaskEvent): TaskEvent & { sequence: number } {
    const db = this.taskConnection(event.taskId).db
    // Tool snapshots replace their prior row without changing insertion order.
    const { sequence: _sequence, media: references, ...input } = event
    const media = references?.length ? references.map(({ expired: _expired, ...reference }) => reference) : undefined
    const row = db.insert(taskEvents).values({ ...input, media }).onConflictDoUpdate({
      target: taskEvents.id,
      set: { text: event.text, title: event.title ?? null, category: event.category, stream: event.stream, edits: event.edits ?? null, media: media ?? null }
    }).returning().get()
    return this.sequencedEvents(event.taskId, [row])[0]
  }

  private sequencedEvents(taskId: string, rows: TaskEventRow[]): (TaskEvent & { sequence: number })[] {
    let expired: Set<string> | undefined
    return rows.map((row) => {
      const event = { ...toTaskEvent(row), sequence: row.sequence }
      if (!event.media) return event
      expired ??= this.taskMedia.expired(taskId)
      const gone = expired
      return gone.size ? { ...event, media: event.media.map((media) => gone.has(media.id) ? { ...media, expired: true } : media) } : event
    })
  }

  readEventMedia(taskId: string): TaskMediaEntry[] {
    if (!this.getTask(taskId)) return []
    const rows = this.taskConnection(taskId).db
      .select({ id: taskEvents.id, sequence: taskEvents.sequence, workerId: taskEvents.workerId, ts: taskEvents.ts, media: taskEvents.media })
      .from(taskEvents).where(and(and(eq(taskEvents.taskId, taskId), eq(taskEvents.hidden, false)), isNotNull(taskEvents.media)))
      .orderBy(asc(taskEvents.sequence)).all()
    let expired: Set<string> | undefined
    return rows.flatMap((row) => {
      if (!row.media?.length) return []
      expired ??= this.taskMedia.expired(taskId)
      const gone = expired
      return [{
        eventId: row.id, sequence: row.sequence, ...(row.workerId ? { workerId: row.workerId } : {}), ts: row.ts, source: row.media[0].source,
        media: gone.size ? row.media.map((media) => gone.has(media.id) ? { ...media, expired: true } : media) : row.media
      }]
    })
  }

  private hasUserStopEvent(taskId: string): boolean {
    return !!this.taskConnection(taskId).db.select({ sequence: taskEvents.sequence }).from(taskEvents)
      .where(and(and(eq(taskEvents.taskId, taskId), eq(taskEvents.hidden, false)), eq(taskEvents.text, 'Stop requested by user.'))).limit(1).get()
  }

  /** Bounded compatibility API for array consumers. */
  readEvents(taskId: string, limit = DEFAULT_TASK_EVENT_PAGE_SIZE): TaskEvent[] {
    return this.readEventsPage({ taskId, limit }).events.map(({ sequence: _sequence, ...event }) => event)
  }

  readEventsPage({ taskId, limit = DEFAULT_TASK_EVENT_PAGE_SIZE, before, after }: TaskEventsRequest): TaskEventsPage {
    if (!Number.isSafeInteger(limit) || limit < 1 || limit > MAX_TASK_EVENT_PAGE_SIZE) throw new Error('Invalid event page limit')
    if (before !== undefined && after !== undefined) throw new Error('Specify only one event cursor')
    for (const cursor of [before, after]) {
      if (cursor !== undefined && (!cursor || cursor.taskId !== taskId || !Number.isSafeInteger(cursor.sequence) || cursor.sequence < 1)) {
        throw new Error('Invalid task event cursor')
      }
    }
    const empty: TaskEventsPage = { events: [], oldestCursor: null, newestCursor: null, hasOlder: false, hasNewer: false }
    if (!this.getTask(taskId)) return empty
    const connection = this.taskConnection(taskId)
    // Keep rows and navigation metadata in the same read snapshot.
    return sqliteTransaction(connection.sqlite, () => {
      const scope = and(eq(taskEvents.taskId, taskId), eq(taskEvents.hidden, false))
      const rows = connection.db.select().from(taskEvents).where(and(scope,
        before ? lt(taskEvents.sequence, before.sequence) : after ? gt(taskEvents.sequence, after.sequence) : undefined
      )).orderBy(after ? asc(taskEvents.sequence) : desc(taskEvents.sequence)).limit(limit).all()
      if (!after) rows.reverse()
      const cursor = (row: TaskEventRow | undefined): TaskEventCursor | null => row ? { taskId, sequence: row.sequence } : null
      const oldestCursor = cursor(rows[0])
      const newestCursor = cursor(rows.at(-1))
      const anchor = before ?? after
      const oldest = oldestCursor?.sequence ?? anchor?.sequence
      const newest = newestCursor?.sequence ?? anchor?.sequence
      const exists = (condition: ReturnType<typeof lt>): boolean => !!connection.db.select({ sequence: taskEvents.sequence })
        .from(taskEvents).where(and(scope, condition)).limit(1).get()
      return {
        events: this.sequencedEvents(taskId, rows), oldestCursor, newestCursor,
        hasOlder: oldest !== undefined && exists(lt(taskEvents.sequence, oldest)),
        hasNewer: newest !== undefined && exists(gt(taskEvents.sequence, newest))
      }
    })
  }

  readTaskOutput(taskId: string, options: { cursor?: number; kinds?: string[]; limit: number; query?: string }): {
    events: (TaskEvent & { sequence: number })[]
    nextCursor: number | null
  } {
    if (!this.getTask(taskId)) return { events: [], nextCursor: null }
    const { cursor = 0, kinds = [], limit, query } = options
    const db = this.taskConnection(taskId).db
    const kindFilter = kinds.length
      ? or(inArray(taskEvents.kind, kinds as TaskEvent['kind'][]), inArray(taskEvents.category, kinds as TaskEvent['category'][]))
      : undefined
    const rows = db.select().from(taskEvents).where(and(
      and(eq(taskEvents.taskId, taskId), eq(taskEvents.hidden, false)), gt(taskEvents.sequence, cursor), kindFilter,
      query === undefined ? undefined : sql`instr(lower(${taskEvents.text}), lower(${query})) > 0`
    )).orderBy(asc(taskEvents.sequence)).limit(limit + 1).all()
    const hasMore = rows.length > limit
    const page = hasMore ? rows.slice(0, limit) : rows
    return {
      events: this.sequencedEvents(taskId, page),
      nextCursor: hasMore ? page.at(-1)!.sequence : null
    }
  }

  saveCheckpoint(task: Task, label: string, commit: string | null): import('@anvil/protocol/types').TaskCheckpoint {
    const db = this.taskConnection(task.id).db
    const sequence = db.select({ sequence: taskEvents.sequence }).from(taskEvents).where(eq(taskEvents.taskId, task.id))
      .orderBy(desc(taskEvents.sequence)).limit(1).get()?.sequence ?? 0
    const excluded = db.all<{ start: number; end: number }>(sql`
      select min(sequence) as start, max(sequence) as end from (
        select sequence, sum(case when hidden = 0 then 1 else 0 end) over (order by sequence) as segment, hidden
        from task_events where task_id = ${task.id}
      ) where hidden = 1 group by segment
    `).map(({ start, end }): [number, number] => [start, end])
    const checkpoint = { id: randomUUID(), taskId: task.id, createdAt: Date.now(), label, commit, sequence }
    db.insert(schema.taskCheckpoints).values({ ...checkpoint, excluded, notes: task.sessionNotes ?? null }).run()
    return checkpoint
  }

  listCheckpoints(taskId: string): import('@anvil/protocol/types').TaskCheckpoint[] {
    const table = schema.taskCheckpoints
    return this.taskConnection(taskId).db.select({
      id: table.id, taskId: table.taskId, label: table.label, createdAt: table.createdAt, commit: table.commit, sequence: table.sequence
    }).from(table).where(eq(table.taskId, taskId)).orderBy(desc(table.createdAt), desc(sql`rowid`)).all()
  }

  private checkpointScope(taskId: string, checkpointId: string) {
    const table = schema.taskCheckpoints
    const row = this.taskConnection(taskId).db.select().from(table).where(and(eq(table.taskId, taskId), eq(table.id, checkpointId))).get()
    if (!row) throw Error('Checkpoint not found')
    const visible = and(lte(taskEvents.sequence, row.sequence),
      ...row.excluded.map(([start, end]) => or(lt(taskEvents.sequence, start), gt(taskEvents.sequence, end))))
    return { row, visible }
  }

  checkpointConversation(taskId: string, checkpointId: string, limit: number) {
    const { visible } = this.checkpointScope(taskId, checkpointId)
    return this.taskConnection(taskId).db
      .select({ sequence: taskEvents.sequence, ts: taskEvents.ts, kind: taskEvents.kind, text: taskEvents.text }).from(taskEvents)
      .where(and(eq(taskEvents.taskId, taskId), visible, or(eq(taskEvents.kind, 'delivery'), eq(taskEvents.category, 'message'))))
      .orderBy(desc(taskEvents.sequence)).limit(limit).all().reverse()
  }

  restoreConversation(taskId: string, checkpointId: string): Task {
    const { row, visible } = this.checkpointScope(taskId, checkpointId)
    const db = this.taskConnection(taskId).db
    return this.transaction(() => {
      db.update(taskEvents).set({ hidden: sql`not (${visible})` }).where(eq(taskEvents.taskId, taskId)).run()
      db.delete(taskReports).where(eq(taskReports.taskId, taskId)).run()
      this.saveTaskReport(db, taskId)
      return this.updateTask(taskId, {
        ...resetProviderSession(), sessionNotes: row.notes ?? undefined
      })!
    }, this.getTask(taskId)!.workspaceId)
  }

  checkpointNotes(taskId: string, checkpointId: string): string | undefined {
    return this.checkpointScope(taskId, checkpointId).row.notes ?? undefined
  }

  readConversation(taskId: string, limit: number, throughSequence?: number): (Pick<TaskEvent, 'ts' | 'kind' | 'text'> & { sequence: number })[] {
    if (!this.getTask(taskId)) return []
    return this.taskConnection(taskId).db
      .select({ sequence: taskEvents.sequence, ts: taskEvents.ts, kind: taskEvents.kind, text: taskEvents.text }).from(taskEvents)
      .where(and(eq(taskEvents.taskId, taskId), eq(taskEvents.hidden, false),
        throughSequence === undefined ? undefined : lte(taskEvents.sequence, throughSequence),
        or(eq(taskEvents.kind, 'delivery'), eq(taskEvents.category, 'message'))))
      .orderBy(desc(taskEvents.sequence)).limit(limit).all().reverse()
  }

  readEarlierSessionMessages(taskId: string, beforeSequence: number) {
    const db = this.taskConnection(taskId).db
    const messages = (order: 'first' | 'last', limit: number) => db
      .select({ sequence: taskEvents.sequence, ts: taskEvents.ts, kind: taskEvents.kind, text: taskEvents.text }).from(taskEvents)
      .where(and(
        and(eq(taskEvents.taskId, taskId), eq(taskEvents.hidden, false)), lt(taskEvents.sequence, beforeSequence), eq(taskEvents.kind, 'delivery'),
        sql`(${taskEvents.text} GLOB 'You:*' OR ${taskEvents.text} GLOB 'You (*):*')`
      ))
      .orderBy(order === 'first' ? asc(taskEvents.sequence) : desc(taskEvents.sequence)).limit(limit).all()
    const first = messages('first', 4)
    const last = messages('last', 32).reverse()
    return [...first, ...last.filter(event => event.sequence > (first.at(-1)?.sequence ?? -1))]
  }

  private beginTaskReport(db: AnvilDatabase, taskId: string): void {
    const latest = db.select({ sequence: taskEvents.sequence }).from(taskEvents)
      .where(and(eq(taskEvents.taskId, taskId), eq(taskEvents.hidden, false))).orderBy(desc(taskEvents.sequence)).limit(1).get()
    const afterSequence = latest?.sequence ?? 0
    db.insert(taskReports).values({ taskId, afterSequence })
      .onConflictDoUpdate({ target: taskReports.taskId, set: { afterSequence } }).run()
  }

  private saveTaskReport(db: AnvilDatabase, taskId: string): void {
    const run = db.select().from(taskReports).where(eq(taskReports.taskId, taskId)).get()
    const report = { summary: this.lastAgentMessage(db, taskId, { after: run?.afterSequence }), reportedAt: Date.now() }
    db.insert(taskReports).values({ taskId, ...report })
      .onConflictDoUpdate({ target: taskReports.taskId, set: report }).run()
  }

  private lastAgentMessage(db: AnvilDatabase, taskId: string, range: { after?: number; until?: number }): string | null {
    const scope = and(
      and(eq(taskEvents.taskId, taskId), eq(taskEvents.hidden, false)),
      range.after === undefined ? undefined : gt(taskEvents.sequence, range.after),
      range.until === undefined ? undefined : lte(taskEvents.ts, range.until)
    )
    const last = db.select({ sequence: taskEvents.sequence }).from(taskEvents).where(and(
      scope, eq(taskEvents.category, 'message'), sql`length(trim(${taskEvents.text}, char(9, 10, 13, 32))) > 0`
    )).orderBy(desc(taskEvents.sequence)).limit(1).get()
    if (!last) return null
    const preceding = db.select({ sequence: taskEvents.sequence }).from(taskEvents).where(and(
      scope, ne(taskEvents.category, 'message'), lt(taskEvents.sequence, last.sequence)
    )).orderBy(desc(taskEvents.sequence)).limit(1).get()
    return db.select({ text: taskEvents.text }).from(taskEvents).where(and(
      scope, eq(taskEvents.category, 'message'), lte(taskEvents.sequence, last.sequence),
      preceding ? gt(taskEvents.sequence, preceding.sequence) : undefined
    )).orderBy(desc(taskEvents.sequence)).limit(DEFAULT_TASK_EVENT_PAGE_SIZE).all()
      .reverse().map((event) => event.text).join('\n')
  }

  getTaskReport(taskId: string): string | undefined {
    const task = this.getTask(taskId)
    if (!task || task.status === 'running') return undefined
    const { db } = this.workspaceConnection(task.workspaceId)
    const saved = db.select().from(taskReports).where(eq(taskReports.taskId, taskId)).get()
    const summary = saved && saved.reportedAt !== null
      ? saved.summary
      : this.lastAgentMessage(db, taskId, { until: task.endedAt })
    const execution = this.getTaskExecution(taskId)
    const issues = task.projectId !== undefined && execution && hasIssuePlan(execution)
      ? this.issueTracker(task.projectId, task.workspaceId).list(execution.parentIssueId)
      : []
    return formatTaskReport(task, summary, issues)
  }

  /** The tracker borrows Store's migrated connection and cannot close it. */
  issueTracker(projectId: string, workspaceId = this.getActiveWorkspace().id): IssueTracker {
    return new IssueTracker(this.workspaceConnection(workspaceId).sqlite, projectId, 'borrowed')
  }

  /** Share one immediate transaction with the borrowed tracker and execution metadata. */
  transaction<Result>(operation: () => Result, workspaceId = this.getActiveWorkspace().id): Result {
    const connection = this.workspaceConnection(workspaceId)
    const changes = () => (connection.sqlite.prepare('SELECT total_changes() AS count').get() as { count: number }).count
    const before = changes()
    const pendingNoticesBefore = this.pendingTaskResultNoticeChanges.length
    this.activityDepth++
    let committed = false
    try {
      const result = sqliteTransaction(connection.sqlite, operation, 'immediate')
      committed = true
      return result
    } finally {
      if (!committed) this.pendingTaskResultNoticeChanges.splice(pendingNoticesBefore)
      this.activityDepth--
      if (committed && this.activityDepth === 0) this.flushTaskResultNoticeChanges()
      // Nested changes are observed only after the outer transaction commits.
      if (committed && changes() !== before) this.activityChanged()
    }
  }

  getWorkspaceDatabasePath(workspaceId: string): string {
    return join(this.getWorkspaceDirectory(workspaceId), 'anvil.db')
  }

  private workspaceConnection(workspaceId: string): WorkspaceConnection {
    this.requireWorkspace(workspaceId)
    const connection = this.storage.open(workspaceId)
    if (this.initializedWorkspaces.has(workspaceId)) return connection
    // Recovery calls Store methods, so mark this workspace before entering it.
    this.initializedWorkspaces.add(workspaceId)
    try {
      this.seedWorkspace(workspaceId, connection.db)
      migrateConversationState(connection.db)
      // An open interval has no reliable end after a crash. Retain checkpoints,
      // but never turn closed-app downtime into measured work during recovery.
      connection.db.update(tasks).set({ workingStartedAt: null }).where(isNotNull(tasks.workingStartedAt)).run()
      this.recoverInterruptedTasks(workspaceId)
      const storedTasks = connection.db.select({ id: tasks.id, status: tasks.status, deliveryStatus: tasks.deliveryStatus }).from(tasks).all()
      const activeOwners = new Set(storedTasks.filter((task) => task.status !== 'cancelled' && task.deliveryStatus !== 'failed').map((task) => task.id))
      new TaskImageStorage(join(this.getWorkspaceDirectory(workspaceId), 'anvil.db.images')).prune(activeOwners)
      new TaskAttachmentStorage(join(this.getWorkspaceDirectory(workspaceId), 'task-attachments')).prune(activeOwners)
      new TaskMediaStorage(join(this.getWorkspaceDirectory(workspaceId), 'task-media')).prune(new Set(storedTasks.map((task) => task.id)))
      pruneTaskGitConfigs(this.getWorkspaceDirectory(workspaceId), new Set(storedTasks.map((task) => task.id)))
      connection.db.update(schema.agentRuns).set({ status: 'interrupted', outcome: 'crashed', retryAt: null, endedAt: Date.now(), updatedAt: Date.now() })
        .where(inArray(schema.agentRuns.status, ['running', 'retrying'])).run()
      connection.db.update(schema.crewWorkers).set({ status: 'blocked', error: CREW_WORKER_RESTART_ERROR })
        .where(inArray(schema.crewWorkers.status, ['queued', 'running'])).run()
      connection.db.update(schema.crews).set({ status: 'blocked', updatedAt: Date.now() })
        .where(inArray(schema.crews.status, ['running', 'waiting'])).run()
      // Restart stops Anvil execution, not other clients sharing the Anvil issue tracker storage.
      for (const row of connection.db.select().from(schema.taskExecutions).all()) {
        if (row.state.budgetQueued) continue
        if (row.state.phase === 'planning' || row.state.phase === 'working' || row.state.phase === 'recovering') {
          this.saveTaskExecution({
            ...row.state,
            phase: 'blocked',
            error: !hasIssuePlan(row.state) ? 'Interrupted by app restart. Send a follow-up to continue.' : 'Interrupted by app restart. Inspect the Anvil issue tracker before requeueing.'
          })
        }
      }
      for (const listener of this.workspaceOpenedListeners) setImmediate(() => listener(workspaceId))
      return connection
    } catch (error) {
      this.initializedWorkspaces.delete(workspaceId)
      this.storage.closeWorkspace(workspaceId)
      throw error
    }
  }

  /** The workspace database that owns a task, for records kept beside it such as crews. */
  taskDatabase(taskId: string): AnvilDatabase {
    return this.taskConnection(taskId).db
  }

  private taskConnection(taskId: string): WorkspaceConnection {
    const task = this.getTask(taskId)
    if (!task) throw new Error('Task not found')
    return this.workspaceConnection(task.workspaceId)
  }

  close(): void {
    if (this.closed) return
    const now = Date.now()
    for (const workspaceId of this.initializedWorkspaces) {
      const db = this.storage.open(workspaceId).db
      sqliteTransaction(db.$client, () => {
        for (const row of db.select().from(tasks).where(isNotNull(tasks.workingStartedAt)).all()) {
          const timing = advanceTaskWorkingTime(toTask(row), false, now)
          db.update(tasks).set({ workingTimeMs: timing.workingTimeMs, workingStartedAt: null }).where(eq(tasks.id, row.id)).run()
        }
      }, 'immediate')
    }
    this.storage.close()
    this.closed = true
    if (this.temporaryDirectory) rmSync(this.dataDirectory, { recursive: true, force: true })
  }

  getConversationState(taskId: string): TaskConversationState {
    return readConversationState(this.taskDatabase(taskId), taskId)
  }

  saveConversationState(taskId: string, state: TaskConversationState): void {
    writeConversationState(this.taskDatabase(taskId), taskId, state)
  }

  getTaskExecution(taskId: string): TaskExecutionState | undefined {
    if (!this.getTask(taskId)) return undefined
    const db = this.taskConnection(taskId).db
    return db.select().from(schema.taskExecutions).where(eq(schema.taskExecutions.taskId, taskId)).get()?.state
  }

  saveTaskExecution(state: TaskExecutionState): TaskExecutionState {
    const task = this.getTask(state.taskId)
    if (!task) throw new Error('Task not found')
    return this.transaction(() => {
      const db = this.taskConnection(state.taskId).db
      db.insert(schema.taskExecutions).values({ taskId: state.taskId, state })
        .onConflictDoUpdate({ target: schema.taskExecutions.taskId, set: { state } }).run()
      this.updateTask(state.taskId, task.factoryRun?.waitingFor !== state.factory?.run.waitingFor ||
        task.factoryRun?.stage !== state.factory?.run.stage ? { triage: undefined } : {})
      return state
    }, task.workspaceId)
  }

}
