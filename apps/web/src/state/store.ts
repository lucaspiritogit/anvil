import { create } from 'zustand'
import type { CrewStartInput } from '@anvil/protocol/crews'
import { hasRunningTaskDiff } from '@anvil/protocol/task-checkout'
import { DEFAULT_TASK_EVENT_PAGE_SIZE, MAX_TASK_EVENT_PAGE_SIZE } from '@anvil/protocol/types'
import { hydrateComposer } from './composer-preferences'
import { carryTaskComposerPrompt } from './task-composer-drafts'
import { enqueueWorkspaceRequest } from './workspace-requests'
import { queueApi } from './queue-api'
import type { SettingsSectionId } from '../settings-sections'
import { DESIGN_BUNDLE_EXTENSION, type AppMode, type Design, type DesignActivity, type DesignCanvas, type DesignSelection } from '@anvil/protocol/design'
import { isDesignBundleFile } from './design-bundle-file'
import { downloadBlob } from './download'
import type {
  AgentDefinition,
  ProviderModelList,
  Project,
  ProjectGitStatus,
  Task,
  TaskComment,
  TaskFileAttachment,
  TaskImageAttachment,
  TaskDiff,
  TaskEvent,
  TaskEventCursor,
  TaskEventsRequest,
  TaskMergeAndPushPreview,
  TaskMergePreview,
  TaskPushPreview,
  Settings, Workspace, WorkspaceSnapshot, WorkspaceSettingsChange, TaskCheckoutMode,
  TaskResultNotice, TaskResultNoticeChange, TaskSteerMode
} from '@anvil/protocol/types'

const MAX_LINES_IN_MEMORY = MAX_TASK_EVENT_PAGE_SIZE

type HistoryDirection = 'initial' | 'older' | 'newer' | 'latest'
export interface TaskEventHistory {
  taskId: string
  oldestCursor: TaskEventCursor | null
  newestCursor: TaskEventCursor | null
  hasOlder: boolean
  hasNewer: boolean
  followingLatest: boolean
  loaded: boolean
  loading: HistoryDirection | null
  error: string | null
}
let taskViewGeneration = 0
interface HistoryRequest {
  promise: Promise<void>
  live: Map<string, TaskEvent>
  direction: HistoryDirection
  before?: number
  after?: number
  newestLiveSequence: number
  background?: boolean
}
let historyRequest: HistoryRequest | null = null
const TASK_EVENT_CACHE_SIZE = 8
const TASK_EVENT_PREFETCH_TTL_MS = 15_000
interface CachedTaskEvents { events: TaskEvent[]; hasOlder: boolean; at: number }
const taskEventCache = new Map<string, CachedTaskEvents>()
const taskEventPrefetches = new Map<string, Promise<void>>()
const rememberTaskEvents = (taskId: string, events: TaskEvent[], hasOlder: boolean): void => {
  const tail = events.slice(-DEFAULT_TASK_EVENT_PAGE_SIZE)
  taskEventCache.delete(taskId)
  taskEventCache.set(taskId, { events: tail, hasOlder: hasOlder || events.length > tail.length, at: Date.now() })
  while (taskEventCache.size > TASK_EVENT_CACHE_SIZE) taskEventCache.delete(taskEventCache.keys().next().value!)
}
export const resetTaskEventCache = (): void => {
  taskEventCache.clear()
  taskEventPrefetches.clear()
}
const captureTaskEvents = (): void => {
  if (historyRequest) return
  const { view, taskEventHistory: history, eventsByTask } = useStore.getState()
  if (view.kind !== 'task' || !history || history.taskId !== view.taskId) return
  if (!history.loaded || history.loading || history.error || history.hasNewer || !history.followingLatest) return
  const events = eventsByTask[view.taskId]
  if (events) rememberTaskEvents(view.taskId, events, history.hasOlder)
}
const evictTaskEvents = () => {
  captureTaskEvents()
  taskViewGeneration += 1
  historyRequest?.live.clear()
  historyRequest = null
  return { eventsByTask: {}, taskEventHistory: null }
}
const emptyHistory = (taskId: string): TaskEventHistory => ({
  taskId, oldestCursor: null, newestCursor: null, hasOlder: false, hasNewer: false,
  followingLatest: true, loaded: false, loading: null, error: null
})
const mergeEvents = (...groups: TaskEvent[][]): TaskEvent[] => {
  const events = new Map<string, TaskEvent>()
  for (const group of groups) for (const event of group) events.set(event.id, event)
  return [...events.values()].sort((a, b) => (a.sequence ?? 0) - (b.sequence ?? 0))
}
const eventCursor = (event: TaskEvent | undefined): TaskEventCursor | null =>
  event?.sequence === undefined ? null : { taskId: event.taskId, sequence: event.sequence }

// A new selection invalidates asynchronous responses from the previous profile.
const modelGenerations = new Map<string, number>()
const modelRequests = new Map<string, Promise<void>>()
let workspaceGeneration = 0
const taskDiffRequests = new Map<string, { view: CenterView; revision: string; generation: number }>()
const deletedTaskIds = new Set<string>()
const taskDiffRevision = (task?: Task): string => JSON.stringify(task ? [
  task.workspaceId, task.status, task.deliveryStatus, task.branchName, task.baseCommit, task.headCommit,
  task.reviewPaths, task.filesChanged, task.additions, task.deletions
] : null)
type CaffeineSave = { value: boolean; status: 'pending' | 'error' }
type TaskResultNoticeError = { workspaceId: string; projectId?: string; message: string }
export type TaskPanel = 'output' | 'changes' | 'issues' | 'crew'
export type CenterView = { kind: 'home' } | { kind: 'analytics' } | { kind: 'ship-queue' } | { kind: 'task'; taskId: string; panel?: TaskPanel }

const sortTaskResultNotices = (notices: TaskResultNotice[]): TaskResultNotice[] => [...notices].sort(
  (a, b) => b.createdAt - a.createdAt || b.resultVersion - a.resultVersion || a.id.localeCompare(b.id)
)

const TASK_SEEN_STORAGE_KEY = 'anvil-task-seen-at'
const DESIGN_PROJECT_DISMISSED_STORAGE_KEY = 'anvil-design-project-dismissed'
const MODE_STORAGE_KEY = 'anvil-mode'

const loadDesignProjectDismissals = (): Record<string, true> => {
  try {
    const stored: unknown = JSON.parse(window.localStorage.getItem(DESIGN_PROJECT_DISMISSED_STORAGE_KEY) ?? '{}')
    if (typeof stored !== 'object' || stored === null) return {}
    return Object.fromEntries(Object.entries(stored).filter((entry): entry is [string, true] => entry[1] === true))
  } catch {
    return {}
  }
}

const saveDesignProjectDismissals = (dismissed: Record<string, true>): void => {
  try { window.localStorage.setItem(DESIGN_PROJECT_DISMISSED_STORAGE_KEY, JSON.stringify(dismissed)) } catch {}
}

const loadMode = (): AppMode => {
  try { return window.localStorage.getItem(MODE_STORAGE_KEY) === 'design' ? 'design' : 'code' } catch { return 'code' }
}

const loadTaskSeenAt = (): Record<string, number> => {
  try {
    const stored: unknown = JSON.parse(window.localStorage.getItem(TASK_SEEN_STORAGE_KEY) ?? '{}')
    if (typeof stored !== 'object' || stored === null) return {}
    return Object.fromEntries(Object.entries(stored).filter((entry): entry is [string, number] => typeof entry[1] === 'number'))
  } catch {
    return {}
  }
}

const mergeTaskResultNotice = (current: TaskResultNotice | undefined, incoming: TaskResultNotice): TaskResultNotice => ({
  ...incoming,
  ...(current?.seenAt !== undefined && incoming.seenAt === undefined ? { seenAt: current.seenAt } : {}),
  ...(current?.dismissedAt !== undefined && incoming.dismissedAt === undefined ? { dismissedAt: current.dismissedAt } : {})
})

interface AnvilState {
  workspaces: Workspace[]
  activeWorkspaceId: string | null
  workspaceSwitching: boolean
  workspaceError: string | null
  selectWorkspace: (workspaceId: string) => Promise<void>
  createWorkspace: (name: string) => Promise<void>
  renameWorkspace: (workspaceId: string, name: string) => Promise<void>
  removeWorkspace: (workspaceId: string) => Promise<void>
  applyWorkspaceSnapshot: (snapshot: WorkspaceSnapshot) => void
  receiveWorkspaceSelection: (snapshot: WorkspaceSnapshot) => void
  applySettingsChange: (change: WorkspaceSettingsChange) => void
  ready: boolean
  projects: Project[]
  tasks: Task[]
  taskSeenAt: Record<string, number>
  createdTask: { id: string; at: number } | null
  markTaskSeen: (taskId: string) => void
  taskResultNotices: TaskResultNotice[]
  taskResultNoticeError: TaskResultNoticeError | null
  applyTaskResultNoticeChange: (change: TaskResultNoticeChange) => void
  markTaskResultNoticeSeen: (noticeId: string) => Promise<void>
  dismissTaskResultNotice: (noticeId: string) => Promise<void>
  agents: AgentDefinition[]
  /** Model catalogues, one per agent, fetched the first time they are needed. */
  modelsByAgent: Record<string, ProviderModelList>
  modelsByWorkspace: Record<string, Record<string, ProviderModelList>>
  invalidateAgentModels: (workspaceId: string) => void
  loadingModelsAgentId: string | null
  settings: Settings | null
  caffeineSave: CaffeineSave | null
  setCaffeineMode: (value: boolean) => Promise<void>

  activeProjectId: string | null
  view: CenterView
  eventsByTask: Record<string, TaskEvent[]>
  taskEventHistory: TaskEventHistory | null
  loadTaskEvents: (taskId: string, direction?: HistoryDirection) => Promise<void>
  diffsByTask: Record<string, TaskDiff>
  diffErrorsByTask: Record<string, string>
  gitStatusByProject: Record<string, ProjectGitStatus>
  commentsByTask: Record<string, TaskComment[]>
  sendingComments: string | null
  commentError: string | null
  shippingTaskIds: Record<string, true>
  gitInitPending: string | null
  gitInitError: string | null

  taskComposerFocusRequest: number
  settingsOpen: boolean
  settingsSection: SettingsSectionId
  settingsProjectId: string | null
  setSettingsSection: (section: SettingsSectionId) => void
  setSettingsProject: (id: string) => void
  sidebarCollapsed: boolean
  mode: AppMode
  setMode: (mode: AppMode) => void
  activeDesignId: string | null
  setActiveDesign: (designId: string | null) => void
  designs: Design[]
  setDesigns: (designs: Design[] | ((current: Design[]) => Design[])) => void
  linkDesign: (designId: string, projectId: string | null) => Promise<Design>
  designProjectPromptsDismissed: Record<string, true>
  dismissDesignProjectPrompt: (designId: string) => void
  designProjectFocusRequest: number
  focusDesignProject: () => void
  designSelection: DesignSelection[]
  setDesignSelection: (selection: DesignSelection[]) => void
  designFrameId: string | null
  setDesignFrameId: (frameId: string | null) => void
  designCanvas: DesignCanvas | null
  setDesignCanvas: (canvas: DesignCanvas | null) => void
  designPageId: string | null
  setDesignPage: (pageId: string) => void
  designActivity: DesignActivity | null
  setDesignActivity: (activity: DesignActivity | null) => void
  designTransfer: { busy: 'importing' | 'exporting' | null; error: string | null }
  exportDesign: (designId: string) => Promise<void>
  importDesign: (file: File) => Promise<void>
  dismissDesignTransferError: () => void
  designFocus: { frameId: string; nonce: number } | null
  focusDesignFrame: (frameId: string) => void
  designHtml: Record<string, string>
  setDesignHtml: (html: Record<string, string>) => void
  designInspectorSlot: HTMLElement | null
  setDesignInspectorSlot: (slot: HTMLElement | null) => void
  taskMenu: { taskId: string; x: number; y: number } | null
  setTaskMenu: (menu: AnvilState['taskMenu']) => void
  deleteTask: (taskId: string) => Promise<void>
  settleTask: (taskId: string) => Promise<void>

  load: () => Promise<void>
  importProject: (onProgress: (done: number, total: number) => void) => Promise<Project | null>
  addProjectFolder: (path: string) => Promise<Project | null>
  cloneProject: (url: string) => Promise<Project | null>
  createProject: (name: string) => Promise<Project>
  removeProject: (id: string) => Promise<void>
  updateProject: (
    id: string,
    patch: Partial<Pick<Project, 'monthlyTokenLimit' | 'monthlyCostLimitUsd' | 'finishOnPush' | 'shipPushes' | 'autoShip' | 'autoSetup'>> & { checkCommand?: string | null; setupCommand?: string | null; shipBranch?: string | null },
    workspaceId?: string
  ) => Promise<void>
  selectProject: (id: string | null) => void
  loadGitStatus: (id: string) => Promise<void>
  initGitRepo: (id: string) => Promise<void>

  shipTask: (taskId: string, input?: { push?: boolean; message?: string }) => Promise<Task>
  undoShip: (taskId: string) => Promise<Task>
  approveTask: (taskId: string, preview: TaskMergePreview) => Promise<void>
  mergeAndPushTask: (taskId: string, preview: TaskMergeAndPushPreview) => Promise<void>
  pushTask: (taskId: string, preview: TaskPushPreview) => Promise<void>

  loadComments: (taskId: string) => Promise<void>
  addComment: (input: {
    taskId: string
    file: string
    side: TaskComment['side']
    lineNumber: number
    body: string
  }) => Promise<void>
  removeComment: (taskId: string, id: string) => Promise<void>
  sendComments: (taskId: string) => Promise<void>

  loadAgentModels: (agentId: string) => Promise<void>
  startTask: (input: { machineId?: string; projectId?: string | null; checkoutMode?: TaskCheckoutMode; startBase?: string; agentId: string; prompt: string; model?: string; reasoningEffort?: string; images?: TaskImageAttachment[]; attachments?: TaskFileAttachment[]; fileReferences?: string[]; crew?: CrewStartInput }) => Promise<Task | undefined>
  steerTask: (taskId: string, message: string, mode?: TaskSteerMode, settings?: { model?: string; reasoningEffort?: string; media?: string[]; targets?: string[] }) => Promise<void>
  removeQueuedPrompt: (taskId: string, id: string) => Promise<void>
  editQueuedPrompt: (taskId: string, id: string, message: string) => Promise<void>
  steerQueuedPrompt: (taskId: string, id: string) => Promise<void>
  cancelTask: (taskId: string) => Promise<void>
  openTask: (taskId: string, panel?: TaskPanel) => Promise<void>
  loadTaskDiff: (taskId: string) => Promise<void>
  prefetchTaskEvents: (taskId: string) => void
  showHome: () => void
  showAnalytics: () => void
  showShipQueue: () => void
  focusTaskComposer: () => void

  applyEvent: (event: TaskEvent) => void
  applyEvents: (events: TaskEvent[]) => void
  applyTaskUpdate: (task: Task) => void
  applyTaskDeleted: (taskId: string) => void

  saveSettings: (patch: Partial<Settings>, workspaceId?: string) => Promise<void>
  toggleSidebar: () => void
  setSettingsOpen: (open: boolean) => void
}

function reduceTaskEvent(s: AnvilState, event: TaskEvent): AnvilState | Partial<AnvilState> {
  const history = s.taskEventHistory
  if (s.workspaceSwitching || s.view.kind !== 'task' || s.view.taskId !== event.taskId || !history) return s
  const existing = s.eventsByTask[event.taskId] ?? []
  // Production IPC always supplies sequence. Unknown ordering must never turn
  // an old snapshot into an apparent new tail event.
  const eventIndex = existing.findIndex((entry) => entry.id === event.id)
  const previous = existing[eventIndex]
  if (event.sequence === undefined && previous?.sequence === undefined) return s
  const ordered = { ...event, sequence: event.sequence ?? previous!.sequence }
  if (historyRequest) {
    const request = historyRequest
    request.newestLiveSequence = Math.max(request.newestLiveSequence, ordered.sequence!)
    // Keep only updates that can overlap the page. A background tail burst
    // must not evict an in-flight older page's snapshot overrides.
    if ((request.before === undefined || ordered.sequence! < request.before) &&
      (request.after === undefined || ordered.sequence! > request.after)) {
      request.live.set(event.id, ordered)
      if (request.live.size > MAX_LINES_IN_MEMORY) {
        let discard: TaskEvent = ordered
        for (const candidate of request.live.values()) {
          if (request.direction === 'newer'
            ? candidate.sequence! > discard.sequence!
            : candidate.sequence! < discard.sequence!) discard = candidate
        }
        request.live.delete(discard.id)
      }
    }
  }
  const beyondTail = ordered.sequence! > (history.newestCursor?.sequence ?? 0)
  if (!previous && beyondTail && historyRequest?.background) return s
  const append = history.followingLatest && beyondTail
  if (!previous && !append) {
    if (!beyondTail || history.hasNewer) return s
    return { taskEventHistory: { ...history, hasNewer: true } }
  }
  const merged = previous ? existing.map((entry, index) => index === eventIndex ? ordered : entry) : [...existing, ordered]
  const events = merged.slice(-MAX_LINES_IN_MEMORY)
  return {
    eventsByTask: { [event.taskId]: events },
    taskEventHistory: { ...history, oldestCursor: eventCursor(events[0]), newestCursor: eventCursor(events.at(-1)),
      hasOlder: history.hasOlder || merged.length > events.length }
  }
}

export const useStore = create<AnvilState>((set, get) => ({
  workspaces: [], activeWorkspaceId: null, workspaceSwitching: false, workspaceError: null,
  receiveWorkspaceSelection: (snapshot) => {
    if (!get().ready || get().workspaceSwitching || get().activeWorkspaceId === snapshot.workspace.id) return
    workspaceGeneration += 1
    get().applyWorkspaceSnapshot(snapshot)
  },
  applyWorkspaceSnapshot: (snapshot) => {
    hydrateComposer(snapshot.workspace.id, snapshot.preferences.composer)
    const changed = get().activeWorkspaceId !== snapshot.workspace.id
    const view = get().view
    const removed = view.kind === 'task' && !snapshot.tasks.some((task) => task.id === view.taskId)
    const workspaceView = view.kind === 'analytics' ? view : { kind: 'home' as const }
    set({
      workspaces: snapshot.workspaces, activeWorkspaceId: snapshot.workspace.id,
      settings: snapshot.settings, projects: snapshot.projects, tasks: snapshot.tasks,
      taskResultNotices: sortTaskResultNotices(snapshot.taskResultNotices.filter((notice) => notice.workspaceId === snapshot.workspace.id)),
      taskResultNoticeError: null,
      activeProjectId: snapshot.preferences.lastProjectId === null
        ? null
        : snapshot.projects.find((project) => project.id === snapshot.preferences.lastProjectId)?.id ?? snapshot.projects[0]?.id ?? null,
      ready: true,
      ...(changed || removed ? { ...evictTaskEvents(), view: changed ? workspaceView : { kind: 'home' as const } } : {}),
      ...(changed ? {
        view: workspaceView, taskMenu: null,
        settingsProjectId: null, settingsSection: 'general', caffeineSave: null,
        modelsByAgent: get().modelsByWorkspace[snapshot.workspace.id] ?? {}, loadingModelsAgentId: null,
        eventsByTask: {}, diffsByTask: {}, diffErrorsByTask: {},
        commentsByTask: {}, sendingComments: null, commentError: null,
        gitStatusByProject: {}, gitInitPending: null, gitInitError: null,
        designs: []
      } : {})
    })
    if (changed) taskEventCache.clear()
  },
  applySettingsChange: ({ workspaceId, settings }) => {
    if (get().activeWorkspaceId === workspaceId && !get().workspaceSwitching) set({ settings })
  },
  selectWorkspace: async (workspaceId) => {
    const generation = ++workspaceGeneration
    const view = get().view
    set({ ...evictTaskEvents(), view: view.kind === 'analytics' ? view : { kind: 'home' }, workspaceSwitching: true, workspaceError: null })
    try {
      await enqueueWorkspaceRequest(async () => {
        const snapshot = await window.anvil.workspaces.select(workspaceId)
        if (generation === workspaceGeneration) get().applyWorkspaceSnapshot(snapshot)
      })
    } catch (error) {
      if (generation !== workspaceGeneration) return
      if (generation === workspaceGeneration) {
        // A prior queued selection may have succeeded. Restore main to the
        // coherent profile still shown by the renderer before enabling input.
        const previous = get().activeWorkspaceId
        try {
          if (previous) {
            const snapshot = await enqueueWorkspaceRequest(() => window.anvil.workspaces.select(previous))
            if (generation === workspaceGeneration) get().applyWorkspaceSnapshot(snapshot)
          }
        } catch {
          if (generation === workspaceGeneration) set({ workspaceError: 'Could not restore the workspace. Retry switching to continue.' })
          return
        }
        if (generation !== workspaceGeneration) return
        set({ workspaceError: error instanceof Error ? error.message : 'Could not switch workspace' })
      }
    }
    if (generation === workspaceGeneration) set({ workspaceSwitching: false })
  },
  createWorkspace: async (name) => {
    const workspace = await window.anvil.workspaces.create(name)
    set({ workspaces: await window.anvil.workspaces.list() })
    await get().selectWorkspace(workspace.id)
    if (get().activeWorkspaceId !== workspace.id) {
      throw new Error('Workspace created, but it could not be selected. Close this dialog and select it from the Workspace menu to finish setup.')
    }
  },
  renameWorkspace: async (workspaceId, name) => {
    await window.anvil.workspaces.rename(workspaceId, name)
    set({ workspaces: await window.anvil.workspaces.list() })
  },
  removeWorkspace: async (workspaceId) => {
    const generation = ++workspaceGeneration
    set({ ...evictTaskEvents(), workspaceSwitching: true, workspaceError: null })
    try {
      const snapshot = await enqueueWorkspaceRequest(() => window.anvil.workspaces.remove(workspaceId))
      if (generation === workspaceGeneration) get().applyWorkspaceSnapshot(snapshot)
    } catch (error) {
      if (generation === workspaceGeneration) set({ workspaceError: error instanceof Error ? error.message : 'Could not delete workspace' })
      throw error
    } finally {
      if (generation === workspaceGeneration) set({ workspaceSwitching: false })
    }
  },
  ready: false,
  projects: [],
  tasks: [],
  taskSeenAt: loadTaskSeenAt(),
  createdTask: null,
  markTaskSeen: (taskId) => {
    set((state) => {
      const known = new Set(state.tasks.map((task) => task.id))
      const taskSeenAt = Object.fromEntries(Object.entries({ ...state.taskSeenAt, [taskId]: Date.now() })
        .filter(([id]) => known.has(id)))
      try { window.localStorage.setItem(TASK_SEEN_STORAGE_KEY, JSON.stringify(taskSeenAt)) } catch {}
      return { taskSeenAt }
    })
  },
  taskResultNotices: [],
  taskResultNoticeError: null,
  applyTaskResultNoticeChange: (change) => {
    if (get().workspaceSwitching || get().activeWorkspaceId !== change.workspaceId) return
    set((state) => {
      if (!change.notice) {
        return { taskResultNotices: state.taskResultNotices.filter((notice) => notice.id !== change.noticeId) }
      }
      if (change.notice.workspaceId !== change.workspaceId || change.notice.projectId !== change.projectId) return state
      const current = state.taskResultNotices.find((notice) => notice.id === change.noticeId)
      return {
        taskResultNotices: sortTaskResultNotices([
          mergeTaskResultNotice(current, change.notice),
          ...state.taskResultNotices.filter((notice) => notice.id !== change.noticeId)
        ]),
        taskResultNoticeError: null
      }
    })
  },
  markTaskResultNoticeSeen: async (noticeId) => {
    const workspaceId = get().activeWorkspaceId
    const current = get().taskResultNotices.find((notice) => notice.id === noticeId)
    const projectId = current?.projectId
    const generation = workspaceGeneration
    if (!workspaceId || !current || get().workspaceSwitching) return
    try {
      const notice = await window.anvil.taskResultNotices.markSeen({ workspaceId, noticeId })
      if (generation !== workspaceGeneration || get().activeWorkspaceId !== workspaceId) return
      get().applyTaskResultNoticeChange({ workspaceId, projectId: notice.projectId, noticeId, notice })
    } catch (error) {
      if (generation === workspaceGeneration && get().activeWorkspaceId === workspaceId) {
        set({ taskResultNoticeError: { workspaceId, projectId, message: error instanceof Error ? error.message : 'Could not acknowledge the task result' } })
      }
    }
  },
  dismissTaskResultNotice: async (noticeId) => {
    const workspaceId = get().activeWorkspaceId
    const current = get().taskResultNotices.find((notice) => notice.id === noticeId)
    const projectId = current?.projectId
    const generation = workspaceGeneration
    if (!workspaceId || !current || get().workspaceSwitching) return
    try {
      if (current.seenAt === undefined) {
        const seen = await window.anvil.taskResultNotices.markSeen({ workspaceId, noticeId })
        if (generation !== workspaceGeneration || get().activeWorkspaceId !== workspaceId) return
        get().applyTaskResultNoticeChange({ workspaceId, projectId: seen.projectId, noticeId, notice: seen })
      }
      const notice = await window.anvil.taskResultNotices.dismiss({ workspaceId, noticeId })
      if (generation !== workspaceGeneration || get().activeWorkspaceId !== workspaceId) return
      get().applyTaskResultNoticeChange({ workspaceId, projectId: notice.projectId, noticeId, notice })
    } catch (error) {
      if (generation === workspaceGeneration && get().activeWorkspaceId === workspaceId) {
        set({ taskResultNoticeError: { workspaceId, projectId, message: error instanceof Error ? error.message : 'Could not dismiss the task result' } })
      }
    }
  },
  agents: [],
  modelsByAgent: {},
  modelsByWorkspace: {},
  invalidateAgentModels: (workspaceId) => {
    modelGenerations.set(workspaceId, (modelGenerations.get(workspaceId) ?? 0) + 1)
    set((state) => ({
      modelsByWorkspace: { ...state.modelsByWorkspace, [workspaceId]: {} },
      ...(state.activeWorkspaceId === workspaceId ? { modelsByAgent: {}, loadingModelsAgentId: null } : {})
    }))
  },
  loadingModelsAgentId: null,
  settings: null,
  caffeineSave: null,

  activeProjectId: null,
  view: { kind: 'home' },
  eventsByTask: {},
  taskEventHistory: null,
  diffsByTask: {},
  diffErrorsByTask: {},
  gitStatusByProject: {},
  gitInitPending: null,
  gitInitError: null,
  commentsByTask: {},
  sendingComments: null,
  commentError: null,
  shippingTaskIds: {},

  taskComposerFocusRequest: 0,
  settingsOpen: false,
  settingsSection: 'general',
  settingsProjectId: null,
  setSettingsSection: (settingsSection) => set({ settingsSection }),
  setSettingsProject: (settingsProjectId) => set({ settingsProjectId }),
  sidebarCollapsed: false,
  mode: loadMode(),
  setMode: (mode) => {
    try { window.localStorage.setItem(MODE_STORAGE_KEY, mode) } catch {}
    const view = get().view
    set({ mode, settingsOpen: false })
    if (mode === 'code' && view.kind === 'task' && get().tasks.find((task) => task.id === view.taskId)?.designId) get().showHome()
  },
  activeDesignId: null,
  setActiveDesign: (activeDesignId) => set({ activeDesignId, designSelection: [], designFrameId: null, designCanvas: null, designPageId: null, designActivity: null, designFocus: null, designHtml: {} }),
  designs: [],
  setDesigns: (update) => set((state) => ({ designs: typeof update === 'function' ? update(state.designs) : update })),
  linkDesign: async (designId, projectId) => {
    const workspaceId = get().activeWorkspaceId
    if (!workspaceId) throw new Error('Workspace is still loading')
    const design = await window.anvil.designs.link(workspaceId, designId, projectId)
    set((state) => {
      const designProjectPromptsDismissed: Record<string, true> = { ...state.designProjectPromptsDismissed, [designId]: true }
      saveDesignProjectDismissals(designProjectPromptsDismissed)
      return {
        designs: state.designs.map((entry) => entry.id === design.id ? design : entry),
        designProjectPromptsDismissed
      }
    })
    return design
  },
  designProjectPromptsDismissed: loadDesignProjectDismissals(),
  dismissDesignProjectPrompt: (designId) => set((state) => {
    const designProjectPromptsDismissed: Record<string, true> = { ...state.designProjectPromptsDismissed, [designId]: true }
    saveDesignProjectDismissals(designProjectPromptsDismissed)
    return { designProjectPromptsDismissed }
  }),
  designProjectFocusRequest: 0,
  focusDesignProject: () => set((state) => ({ designProjectFocusRequest: state.designProjectFocusRequest + 1 })),
  designFrameId: null,
  setDesignFrameId: (designFrameId) => set({ designFrameId }),
  designSelection: [],
  setDesignSelection: (designSelection) => {
    const { activeWorkspaceId, activeDesignId } = get()
    set({ designSelection })
    if (activeWorkspaceId && activeDesignId) void window.anvil.designs.select(activeWorkspaceId, activeDesignId, designSelection).catch(() => {})
  },
  designCanvas: null,
  setDesignCanvas: (designCanvas) => {
    const { designPageId } = get()
    const pageId = !designCanvas || designCanvas.pages.some((page) => page.id === designPageId) ? designPageId : designCanvas.pages[0]?.id ?? null
    set({ designCanvas })
    if (pageId !== designPageId && pageId) get().setDesignPage(pageId)
  },
  designPageId: null,
  setDesignPage: (designPageId) => {
    const { activeWorkspaceId, activeDesignId } = get()
    if (get().designPageId === designPageId) return
    set({ designPageId })
    if (activeWorkspaceId && activeDesignId) void window.anvil.designs.viewPage(activeWorkspaceId, activeDesignId, designPageId).catch(() => {})
  },
  designActivity: null,
  setDesignActivity: (designActivity) => set({ designActivity }),
  designTransfer: { busy: null, error: null },
  exportDesign: async (designId) => {
    const { activeWorkspaceId: workspaceId, designs, designTransfer } = get()
    const design = designs.find((entry) => entry.id === designId)
    if (!workspaceId || !design || designTransfer.busy) return
    set({ designTransfer: { busy: 'exporting', error: null } })
    try {
      const { filename, blob } = await window.anvil.designs.exportBundle(workspaceId, designId)
      downloadBlob(blob, filename)
      set({ designTransfer: { busy: null, error: null } })
    } catch (cause) {
      set({ designTransfer: { busy: null, error: `Could not export ${design.name}: ${cause instanceof Error ? cause.message : String(cause)}` } })
    }
  },
  importDesign: async (file) => {
    const { activeWorkspaceId: workspaceId, designTransfer } = get()
    if (!workspaceId || designTransfer.busy) return
    if (!isDesignBundleFile(file)) {
      set({ designTransfer: { busy: null, error: `${file.name} is not a design bundle. Choose an ${DESIGN_BUNDLE_EXTENSION} file.` } })
      return
    }
    set({ designTransfer: { busy: 'importing', error: null } })
    try {
      const design = await window.anvil.designs.importBundle(workspaceId, file)
      const list = await window.anvil.designs.list(workspaceId).catch(() => [...get().designs.filter((entry) => entry.id !== design.id), design])
      if (get().activeWorkspaceId === workspaceId) {
        set({ designs: list.some((entry) => entry.id === design.id) ? list : [...list, design] })
        get().setActiveDesign(design.id)
      }
      set({ designTransfer: { busy: null, error: null } })
    } catch (cause) {
      set({ designTransfer: { busy: null, error: `Could not import ${file.name}: ${cause instanceof Error ? cause.message : String(cause)}` } })
    }
  },
  dismissDesignTransferError: () => set((state) => ({ designTransfer: { ...state.designTransfer, error: null } })),
  designFocus: null,
  focusDesignFrame: (frameId) => set((state) => ({ designFocus: { frameId, nonce: (state.designFocus?.nonce ?? 0) + 1 } })),
  designHtml: {},
  setDesignHtml: (designHtml) => set({ designHtml }),
  designInspectorSlot: null,
  setDesignInspectorSlot: (designInspectorSlot) => set({ designInspectorSlot }),
  taskMenu: null,
  setTaskMenu: (taskMenu) => set({ taskMenu }),

  load: async () => {
    const generation = ++workspaceGeneration
    set(evictTaskEvents())
    try {
      await enqueueWorkspaceRequest(async () => {
        const [snapshot, agents] = await Promise.all([window.anvil.workspaces.snapshot(), window.anvil.agents.list()])
        if (generation !== workspaceGeneration) return
        set({ agents })
        get().applyWorkspaceSnapshot(snapshot)
        set({ workspaceError: null, workspaceSwitching: false })
      })
    } catch (error) {
      if (generation !== workspaceGeneration) return
      if (generation === workspaceGeneration) set({ workspaceError: error instanceof Error ? error.message : 'Could not load workspace' })
    }
  },

  importProject: async (onProgress) => {
    const workspaceId = get().activeWorkspaceId
    if (!workspaceId) throw new Error('Select a workspace before adding a project')
    const sourceProjectId = get().activeProjectId
    const generation = workspaceGeneration
    const project = await window.anvil.projects.importFromDisk(workspaceId, onProgress)
    if (!project) return null
    await enqueueWorkspaceRequest(() => window.anvil.workspaces.setPreferences(workspaceId, { lastProjectId: project.id }))
    if (generation !== workspaceGeneration) return null
    carryTaskComposerPrompt(workspaceId, sourceProjectId, project.id)
    set((s) => ({
      projects: s.projects.some((p) => p.id === project.id) ? s.projects : [...s.projects, project],
      activeProjectId: project.id,
      ...evictTaskEvents(),
      view: { kind: 'home' }
    }))
    return project
  },

  addProjectFolder: async (path) => {
    const workspaceId = get().activeWorkspaceId
    if (!workspaceId) throw new Error('Select a workspace before adding a project')
    const sourceProjectId = get().activeProjectId
    const generation = workspaceGeneration
    const project = await window.anvil.projects.add(path, workspaceId)
    await enqueueWorkspaceRequest(() => window.anvil.workspaces.setPreferences(workspaceId, { lastProjectId: project.id }))
    if (generation !== workspaceGeneration) return null
    carryTaskComposerPrompt(workspaceId, sourceProjectId, project.id)
    set((s) => ({
      projects: s.projects.some((p) => p.id === project.id) ? s.projects : [...s.projects, project],
      activeProjectId: project.id,
      ...evictTaskEvents(),
      view: { kind: 'home' }
    }))
    return project
  },

  createProject: async (name) => {
    const project = await window.anvil.projects.create(name, get().activeWorkspaceId ?? undefined)
    set((s) => ({ projects: s.projects.some((p) => p.id === project.id) ? s.projects : [...s.projects, project] }))
    return project
  },

  cloneProject: async (url) => {
    const workspaceId = get().activeWorkspaceId
    const sourceProjectId = get().activeProjectId
    const generation = workspaceGeneration
    const project = await window.anvil.projects.clone(url, workspaceId ?? undefined)
    if (workspaceId) await enqueueWorkspaceRequest(() => window.anvil.workspaces.setPreferences(workspaceId, { lastProjectId: project.id }))
    if (generation !== workspaceGeneration) return null
    if (workspaceId) carryTaskComposerPrompt(workspaceId, sourceProjectId, project.id)
    set((s) => ({
      projects: s.projects.some((p) => p.id === project.id) ? s.projects : [...s.projects, project],
      activeProjectId: project.id,
      ...evictTaskEvents(),
      view: { kind: 'home' }
    }))
    return project
  },

  removeProject: async (id) => {
    const projects = await window.anvil.projects.remove(id)
    set((s) => {
      const { [id]: _removed, ...gitStatusByProject } = s.gitStatusByProject
      const tasks = s.tasks.filter((task) => task.projectId !== id)
      const view = s.view
      return {
        ...(view.kind === 'task' && !tasks.some((task) => task.id === view.taskId) ? evictTaskEvents() : {}),
        projects,
        gitStatusByProject,
        tasks,
        taskResultNotices: s.taskResultNotices.filter((notice) => notice.projectId !== id),
        activeProjectId: s.activeProjectId === id ? (projects[0]?.id ?? null) : s.activeProjectId,
        view: view.kind === 'task' && !tasks.some((task) => task.id === view.taskId) ? { kind: 'home' } : view
      }
    })
  },

  updateProject: async (id, patch, destinationId) => {
    const workspaceId = destinationId ?? get().activeWorkspaceId
    if (!workspaceId) throw new Error('Workspace is still loading')
    await enqueueWorkspaceRequest(async () => {
      const project = await window.anvil.projects.update({ id, ...patch, workspaceId })
      if (!project) throw new Error('Project is unavailable')
      if (get().activeWorkspaceId !== workspaceId) return
      set((s) => ({ projects: s.projects.map((item) => (item.id === id ? project : item)) }))
    })
  },

  selectProject: (id) => {
    const workspaceId = get().activeWorkspaceId
    if (!workspaceId || get().workspaceSwitching) return
    if (id !== null && !get().projects.some((project) => project.id === id)) return
    set({ ...evictTaskEvents(), activeProjectId: id, view: { kind: 'home' } })
    void enqueueWorkspaceRequest(() => window.anvil.workspaces.setPreferences(workspaceId, { lastProjectId: id }))
      .catch((error: unknown) => {
        if (get().activeWorkspaceId === workspaceId) set({ workspaceError: error instanceof Error ? error.message : 'Could not save project selection' })
      })
  },

  loadGitStatus: async (id) => {
    const generation = workspaceGeneration
    const status = await window.anvil.projects.gitStatus(id)
    if (generation !== workspaceGeneration || get().workspaceSwitching) return
    set((s) => ({ gitStatusByProject: { ...s.gitStatusByProject, [id]: status } }))
  },

  initGitRepo: async (id) => {
    const generation = workspaceGeneration
    set({ gitInitPending: id, gitInitError: null })
    try {
      const status = await window.anvil.projects.gitInit(id)
      if (generation !== workspaceGeneration) return
      set((s) => ({
        gitStatusByProject: { ...s.gitStatusByProject, [id]: status },
        gitInitPending: null
      }))
    } catch (error) {
      if (generation !== workspaceGeneration) return
      set({
        gitInitPending: null,
        gitInitError: error instanceof Error ? error.message : String(error)
      })
    }
  },

  loadAgentModels: async (agentId) => {
    const workspaceId = get().activeWorkspaceId
    if (!workspaceId || get().workspaceSwitching) return
    const modelGeneration = modelGenerations.get(workspaceId) ?? 0
    const current = (): boolean => get().activeWorkspaceId === workspaceId && modelGeneration === (modelGenerations.get(workspaceId) ?? 0)
    const requestKey = JSON.stringify([workspaceId, agentId, modelGeneration])
    if (get().modelsByAgent[agentId]) return
    const pending = modelRequests.get(requestKey)
    if (pending) return pending
    set({ loadingModelsAgentId: agentId })
    const request = (async () => {
      let list: ProviderModelList
      try {
        list = await window.anvil.agents.models(agentId, workspaceId)
      } catch (err) {
        list = { agentId, models: [], error: err instanceof Error ? err.message : String(err) }
      }
      if (!current()) return
      set((s) => ({
        modelsByAgent: { ...s.modelsByAgent, [agentId]: list },
        modelsByWorkspace: { ...s.modelsByWorkspace, [workspaceId]: { ...s.modelsByWorkspace[workspaceId], [agentId]: list } },
        ...(s.loadingModelsAgentId === agentId ? { loadingModelsAgentId: null } : {})
      }))
    })()
    modelRequests.set(requestKey, request)
    try {
      await request
    } finally {
      modelRequests.delete(requestKey)
    }
  },

  startTask: async ({ machineId, projectId: requestedProjectId, checkoutMode, startBase, agentId, prompt, model, reasoningEffort, images, attachments, fileReferences, crew }) => {
    if (get().workspaceSwitching || !get().ready) throw new Error('Workspace is still loading')
    const generation = workspaceGeneration
    const projectId = requestedProjectId === undefined ? get().activeProjectId : requestedProjectId
    if (get().activeProjectId !== projectId) throw new Error('The selected project changed. Review the task and try again.')
    const workspaceId = get().activeWorkspaceId ?? undefined
    const input = {
      workspaceId,
      ...(projectId ? { projectId } : {}), checkoutMode, agentId, prompt, model,
      ...(startBase ? { startBase } : {}),
      ...(images?.length ? { images } : {}),
      ...(attachments?.length ? { attachments } : {}),
      ...(fileReferences?.length ? { fileReferences } : {}),
      ...(reasoningEffort !== undefined ? { reasoningEffort } : {}),
      ...(crew ? { crew } : {})
    }
    const task = machineId && workspaceId
      ? await window.anvil.tasks.startOnMachine(machineId, workspaceId, input)
      : await window.anvil.tasks.start(input)
    if (generation !== workspaceGeneration) return undefined
    set((s) => ({
      // SSE may deliver preparation, cancellation, or failure before the RPC
      // response arrives. The creation snapshot must not undo those updates.
      tasks: [s.tasks.find((item) => item.id === task.id) ?? task, ...s.tasks.filter((item) => item.id !== task.id)],
      createdTask: { id: task.id, at: Date.now() }
    }))
    return task
  },

  steerTask: async (taskId, message, mode, settings) => {
    // Task/session selection and inherited settings are authoritative in main.
    // Updates arrive through task:updated, not a potentially stale IPC snapshot.
    await window.anvil.tasks.steer({ taskId, message, ...(mode ? { mode } : {}), ...settings })
  },

  removeQueuedPrompt: async (taskId, id) => {
    await queueApi().removeQueued({ taskId, id })
  },

  editQueuedPrompt: async (taskId, id, message) => {
    await queueApi().editQueued({ taskId, id, message })
  },

  steerQueuedPrompt: async (taskId, id) => {
    await queueApi().steerQueued({ taskId, id })
  },

  cancelTask: async (taskId) => {
    await window.anvil.tasks.cancel(taskId)
  },

  settleTask: async (taskId) => {
    const task = await window.anvil.tasks.settle(taskId)
    get().applyTaskUpdate(task)
  },

  deleteTask: async (taskId) => {
    await window.anvil.tasks.delete(taskId)
    get().applyTaskDeleted(taskId)
  },

  applyTaskDeleted: (taskId) => {
    deletedTaskIds.add(taskId)
    taskDiffRequests.delete(taskId)
    set((state) => {
      const withoutTask = <Value,>(cache: Record<string, Value>): Record<string, Value> =>
        Object.fromEntries(Object.entries(cache).filter(([id]) => id !== taskId))
      return {
        tasks: state.tasks.filter((task) => task.id !== taskId),
        taskResultNotices: state.taskResultNotices.filter((notice) => notice.taskId !== taskId),
        ...(state.view.kind === 'task' && state.view.taskId === taskId ? evictTaskEvents() : {}),
        diffsByTask: withoutTask(state.diffsByTask),
        diffErrorsByTask: withoutTask(state.diffErrorsByTask),
        commentsByTask: withoutTask(state.commentsByTask),
        view: state.view.kind === 'task' && state.view.taskId === taskId
          ? { kind: 'home' as const } : state.view,
        taskMenu: state.taskMenu?.taskId === taskId ? null : state.taskMenu,
        sendingComments: state.sendingComments === taskId ? null : state.sendingComments
      }
    })
    taskEventCache.delete(taskId)
  },

  openTask: async (taskId, panel) => {
    const task = get().tasks.find((item) => item.id === taskId)
    if (!task) {
      get().showHome()
      return
    }
    const currentView = get().view
    if (currentView.kind !== 'task' || currentView.taskId !== taskId) {
      set({ ...evictTaskEvents(), activeProjectId: task.projectId ?? null, view: { kind: 'task', taskId, ...(panel ? { panel } : {}) } })
    }
    get().markTaskSeen(taskId)
    await get().loadTaskEvents(taskId)
  },

  loadTaskEvents: (taskId, direction = 'initial') => {
    const state = get()
    if (state.workspaceSwitching || state.view.kind !== 'task' || state.view.taskId !== taskId ||
      !state.tasks.some((task) => task.id === taskId)) return Promise.resolve()
    if (historyRequest?.background && direction !== 'initial') {
      historyRequest = null
      const shown = get().taskEventHistory
      if (shown?.taskId === taskId) set({ taskEventHistory: { ...shown, hasNewer: true } })
    }
    if (historyRequest) return historyRequest.promise
    const history = get().taskEventHistory ?? emptyHistory(taskId)
    if (direction === 'initial' && history.loaded && !history.error) return Promise.resolve()
    if (direction === 'older' && (!history.hasOlder || !history.oldestCursor)) return Promise.resolve()
    if (direction === 'newer' && (!history.hasNewer || !history.newestCursor)) return Promise.resolve()
    const workspace = workspaceGeneration
    const workspaceId = state.activeWorkspaceId
    const view = taskViewGeneration
    const request: HistoryRequest = {
      promise: Promise.resolve(), live: new Map(), direction, newestLiveSequence: 0,
      before: direction === 'older' ? history.oldestCursor!.sequence : undefined,
      after: direction === 'newer' ? history.newestCursor!.sequence : undefined
    }
    historyRequest = request
    const current = (): boolean => {
      const state = get()
      return historyRequest === request && workspace === workspaceGeneration &&
        workspaceId === state.activeWorkspaceId && view === taskViewGeneration &&
        state.view.kind === 'task' && state.view.taskId === taskId &&
        state.tasks.some((task) => task.id === taskId)
    }
    const input: TaskEventsRequest = {
      taskId, limit: DEFAULT_TASK_EVENT_PAGE_SIZE,
      ...(direction === 'older' ? { before: history.oldestCursor! } : {}),
      ...(direction === 'newer' ? { after: history.newestCursor! } : {})
    }
    const cached = direction === 'initial' && !history.loaded ? taskEventCache.get(taskId) : undefined
    if (cached) request.background = true
    set(cached ? {
      eventsByTask: { [taskId]: cached.events },
      taskEventHistory: { ...emptyHistory(taskId), oldestCursor: eventCursor(cached.events[0]),
        newestCursor: eventCursor(cached.events.at(-1)), hasOlder: cached.hasOlder, loaded: true }
    } : {
      eventsByTask: { [taskId]: state.eventsByTask[taskId] ?? [] },
      taskEventHistory: { ...history, loading: direction, error: null,
        followingLatest: direction === 'older' ? false : history.followingLatest }
    })
    // Defer invocation so duplicate callers always see the same request promise.
    request.promise = Promise.resolve().then(async () => {
      try {
        if (!current()) return
        const page = await window.anvil.tasks.eventsPage(input)
        if (!current()) return
        const state = get()
        const retained = state.eventsByTask[taskId] ?? []
        const live = [...request.live.values()]
        const replacing = direction === 'initial' || direction === 'latest'
        const fetched = mergeEvents(page.events, live.filter((event) =>
          page.events.some((row) => row.id === event.id) ||
          ((replacing || (direction === 'newer' && !page.hasNewer)) &&
            event.sequence! > (page.newestCursor?.sequence ?? input.after?.sequence ?? 0))))
        const merged = replacing ? fetched : mergeEvents(fetched, retained)
        const events = direction === 'older' ? merged.slice(0, MAX_LINES_IN_MEMORY) : merged.slice(-MAX_LINES_IN_MEMORY)
        const trimmed = merged.length > events.length
        const hasOlder = direction === 'older' ? page.hasOlder :
          replacing ? page.hasOlder || trimmed : history.hasOlder || trimmed
        const hasNewer = direction === 'older' ? history.hasNewer || trimmed || state.taskEventHistory!.hasNewer :
          page.hasNewer || request.newestLiveSequence > (events.at(-1)?.sequence ?? 0)
        set({ eventsByTask: { [taskId]: events }, taskEventHistory: {
          taskId, oldestCursor: eventCursor(events[0]), newestCursor: eventCursor(events.at(-1)),
          hasOlder, hasNewer, followingLatest: direction !== 'older' && !hasNewer,
          loaded: true, loading: null, error: null
        } })
      } catch (error) {
        if (!current()) return
        set({ taskEventHistory: { ...get().taskEventHistory!, loading: null,
          error: error instanceof Error ? error.message : String(error) } })
      } finally {
        if (historyRequest === request) historyRequest = null
      }
    })
    return request.promise
  },

  prefetchTaskEvents: (taskId) => {
    const state = get()
    if (state.workspaceSwitching || taskEventPrefetches.has(taskId) || !state.tasks.some((task) => task.id === taskId)) return
    if (state.view.kind === 'task' && state.view.taskId === taskId) return
    const cached = taskEventCache.get(taskId)
    if (cached && Date.now() - cached.at < TASK_EVENT_PREFETCH_TTL_MS) return
    const generation = workspaceGeneration
    const startedAt = Date.now()
    const request = window.anvil.tasks.eventsPage({ taskId, limit: DEFAULT_TASK_EVENT_PAGE_SIZE }).then((page) => {
      if (generation !== workspaceGeneration || !get().tasks.some((task) => task.id === taskId)) return
      if ((taskEventCache.get(taskId)?.at ?? 0) > startedAt) return
      rememberTaskEvents(taskId, page.events, page.hasOlder)
    }, () => {}).finally(() => { taskEventPrefetches.delete(taskId) })
    taskEventPrefetches.set(taskId, request)
  },

  loadTaskDiff: async (taskId) => {
    if (get().diffsByTask[taskId]) return
    const task = get().tasks.find((task) => task.id === taskId)
    if (!task || !['reviewable', 'approved'].includes(task.deliveryStatus) && !hasRunningTaskDiff(task)) return
    const revision = taskDiffRevision(task)
    const view = get().view
    const generation = workspaceGeneration
    const pending = taskDiffRequests.get(taskId)
    if (pending?.view === view && pending.revision === revision && pending.generation === generation) return
    const request = { view, revision, generation }
    taskDiffRequests.set(taskId, request)
    set((s) => ({ diffErrorsByTask: { ...s.diffErrorsByTask, [taskId]: '' } }))
    const current = (): boolean => taskDiffRequests.get(taskId) === request &&
      generation === workspaceGeneration && get().view === view &&
      revision === taskDiffRevision(get().tasks.find((task) => task.id === taskId))
    try {
      const diff = await window.anvil.tasks.diff(taskId)
      if (!current()) return
      set((s) => ({
        diffsByTask: { ...s.diffsByTask, [taskId]: diff },
        diffErrorsByTask: { ...s.diffErrorsByTask, [taskId]: '' }
      }))
    } catch (error) {
      if (!current()) return
      set((s) => ({
        diffErrorsByTask: {
          ...s.diffErrorsByTask,
          [taskId]: error instanceof Error ? error.message : String(error)
        }
      }))
    } finally {
      if (taskDiffRequests.get(taskId) === request) taskDiffRequests.delete(taskId)
    }
  },

  shipTask: async (taskId, input = {}) => {
    set((s) => ({ shippingTaskIds: { ...s.shippingTaskIds, [taskId]: true } }))
    try {
      const task = await window.anvil.tasks.ship({ taskId, ...input })
      set((s) => ({
        tasks: s.tasks.map((item) => (item.id === task.id ? task : item)),
        commentError: null
      }))
      return task
    } finally {
      set((s) => {
        const { [taskId]: _, ...shippingTaskIds } = s.shippingTaskIds
        return { shippingTaskIds }
      })
    }
  },

  undoShip: async (taskId) => {
    const task = await window.anvil.tasks.undoShip(taskId)
    set((s) => ({
      tasks: s.tasks.map((item) => (item.id === task.id ? task : item)),
      diffsByTask: Object.fromEntries(Object.entries(s.diffsByTask).filter(([id]) => id !== taskId)),
      commentError: null
    }))
    return task
  },

  approveTask: async (taskId, preview) => {
    const task = await window.anvil.tasks.approve({ taskId, preview })
    set((s) => ({
      tasks: s.tasks.map((item) => (item.id === task.id ? task : item)),
      commentError: null
    }))
  },

  mergeAndPushTask: async (taskId, preview) => {
    const task = await window.anvil.tasks.mergeAndPush({ taskId, preview })
    set((s) => ({
      tasks: s.tasks.map((item) => (item.id === task.id ? task : item)),
      commentError: null
    }))
  },

  pushTask: async (taskId, preview) => {
    const task = await window.anvil.tasks.push({ taskId, preview })
    set((s) => ({
      tasks: s.tasks.map((item) => (item.id === task.id ? task : item)),
      commentError: null
    }))
  },

  loadComments: async (taskId) => {
    const comments = await window.anvil.comments.list(taskId)
    if (!get().tasks.some((task) => task.id === taskId)) return
    set((s) => ({ commentsByTask: { ...s.commentsByTask, [taskId]: comments } }))
  },

  addComment: async (input) => {
    try {
      const comments = await window.anvil.comments.add(input)
      if (!get().tasks.some((task) => task.id === input.taskId)) return
      set((s) => ({
        commentsByTask: { ...s.commentsByTask, [input.taskId]: comments },
        commentError: null
      }))
    } catch (error) {
      set({ commentError: error instanceof Error ? error.message : String(error) })
    }
  },

  removeComment: async (taskId, id) => {
    const comments = await window.anvil.comments.remove({ taskId, id })
    if (!get().tasks.some((task) => task.id === taskId)) return
    set((s) => ({ commentsByTask: { ...s.commentsByTask, [taskId]: comments } }))
  },

  sendComments: async (taskId) => {
    set({ sendingComments: taskId, commentError: null })
    try {
      const { task, comments } = await window.anvil.comments.send(taskId)
      if (!get().tasks.some((item) => item.id === taskId)) return
      set((s) => ({
        tasks: s.tasks.map((item) => (item.id === task.id ? task : item)),
        commentsByTask: { ...s.commentsByTask, [taskId]: comments },
        diffsByTask: Object.fromEntries(
          Object.entries(s.diffsByTask).filter(([key]) => key !== taskId)
        ),
        sendingComments: null
      }))
    } catch (error) {
      set({
        sendingComments: null,
        commentError: error instanceof Error ? error.message : String(error)
      })
    }
  },

  showHome: () => set({ ...evictTaskEvents(), view: { kind: 'home' } }),
  showAnalytics: () => set({ ...evictTaskEvents(), view: { kind: 'analytics' } }),
  showShipQueue: () => set({ ...evictTaskEvents(), view: { kind: 'ship-queue' } }),
  focusTaskComposer: () => set((state) => {
    if (!state.activeWorkspaceId || state.workspaceSwitching || state.settingsOpen || state.taskMenu) return state
    return {
      ...evictTaskEvents(),
      view: { kind: 'home' },
      taskComposerFocusRequest: state.taskComposerFocusRequest + 1
    }
  }),

  applyEvent: (event) => set((s) => reduceTaskEvent(s, event)),
  applyEvents: (events) => set((s) => {
    let next = s
    for (const event of events) {
      const change = reduceTaskEvent(next, event)
      if (change !== next) next = { ...next, ...change }
    }
    return next
  }),

  applyTaskUpdate: (task) =>
    set((s) => {
      if (task.workspaceId !== s.activeWorkspaceId) return s
      const existingTask = s.tasks.find((item) => item.id === task.id)
      if (!existingTask && deletedTaskIds.has(task.id)) return s
      const changed = taskDiffRevision(existingTask) !== taskDiffRevision(task)
      if (changed) taskDiffRequests.delete(task.id)
      return {
        // Other clients learn about newly created tasks through this event.
        tasks: existingTask
          ? s.tasks.map((item) => (item.id === task.id ? task : item))
          : [task, ...s.tasks],
        ...(changed ? {
          diffsByTask: Object.fromEntries(Object.entries(s.diffsByTask).filter(([id]) => id !== task.id)),
          diffErrorsByTask: Object.fromEntries(Object.entries(s.diffErrorsByTask).filter(([id]) => id !== task.id))
        } : {})
      }
    }),

  saveSettings: async (patch, destinationId) => {
    const workspaceId = destinationId ?? get().activeWorkspaceId
    const generation = workspaceGeneration
    if (!workspaceId) throw new Error('Workspace is still loading')
    await enqueueWorkspaceRequest(async () => {
      const settings = await window.anvil.settings.set(workspaceId, patch)
      if (get().activeWorkspaceId === workspaceId && generation === workspaceGeneration) set({ settings })
    })
  },

  setCaffeineMode: async (value) => {
    const request: CaffeineSave = { value, status: 'pending' }
    set({ caffeineSave: request })
    try {
      await get().saveSettings({ caffeineMode: value })
      if (get().caffeineSave === request) set({ caffeineSave: null })
    } catch {
      // Only the latest choice controls feedback. Confirmed settings still
      // reflect successful earlier writes if the latest request fails.
      if (get().caffeineSave === request) {
        set({ caffeineSave: { value, status: 'error' } })
      }
    }
  },

  toggleSidebar: () => set((s) => ({ sidebarCollapsed: !s.sidebarCollapsed })),
  setSettingsOpen: (open) => set((state) => {
    if (state.settingsOpen === open) return state
    return open
      ? { settingsOpen: true, settingsSection: 'general', settingsProjectId: state.activeProjectId }
      : { settingsOpen: false }
  })
}))
