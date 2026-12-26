import type { UpdatableAgentId } from './agent-updates'
import type { AnalyticsRange, TaskEventsRequest, AgentAccountTarget, AgentAccountConnect, AgentAccountCallback, AgentRateLimitTarget, TaskFileAttachment, TaskImageAttachment, WallpaperUpload, PullRequestField, PullRequestPreview, Settings, WorkspacePreferences, TaskComment, TaskMergeAndPushPreview, TaskMergePreview, TaskPushPreview, ConnectionsConfigure, TaskCheckoutMode, TaskKind, TaskSteerMode } from './types'
import type { BrowserHostAnswer } from './browser-host'
import type { PortExposeRequest } from './ports'
import type { BoardCardPriority, BoardCardStatus } from './board'

/** Shared domain request contracts for the runtime and HTTP clients. */
export interface IpcRequests {
  'app:machine-name': undefined
  'app:caffeine': undefined
  'app:update-state': undefined
  'app:update-check': { force?: boolean } | undefined
  'app:update-install': undefined
  'browser-host:register': { addresses: string[] }
  'browser-host:poll': { hostId: string }
  'browser-host:answer': BrowserHostAnswer
  'ports:list': undefined
  'ports:expose': PortExposeRequest
  'ports:stop': { port: number }
  'wallpapers:directory': string | undefined
  'wallpapers:list': string | undefined
  'wallpapers:import': { path: string; workspaceId?: string }
  'wallpapers:upload': WallpaperUpload & { workspaceId?: string }
  'wallpapers:read': string | { workspaceId: string; id: string }
  'settings:get': string | undefined
  'settings:set': { workspaceId: string; patch: Partial<Settings> }
  'connections:status': string | undefined
  'connections:test': string
  'connections:configure': ConnectionsConfigure
  'workspaces:list': undefined
  'workspaces:snapshot': undefined
  'workspaces:create': string
  'workspaces:rename': { workspaceId: string; name: string }
  'workspaces:remove': string
  'workspaces:select': string
  'workspaces:preferences:get': string
  'workspaces:preferences:set': { workspaceId: string; patch: Partial<WorkspacePreferences> }
  'accounts:status': AgentAccountTarget
  'accounts:rate-limits': AgentRateLimitTarget
  'accounts:connect': AgentAccountConnect
  'accounts:disconnect': AgentAccountTarget
  'accounts:cancel': AgentAccountTarget & { sessionId: string }
  'accounts:codex-callback': AgentAccountCallback
  'agents:list': undefined
  'agents:models': { agentId: string; workspaceId?: string }
  'agents:versions': undefined
  'agents:commands': { agentId: string; workspaceId?: string; projectId?: string; taskId?: string }
  'agents:update-state': undefined
  'agents:update-check': { force?: boolean } | undefined
  'agents:update-install': { agentId: UpdatableAgentId }
  'analytics:get': AnalyticsRange
  'board:list': string
  'board:create': { workspaceId: string; projectId?: string; title: string; description?: string; status: BoardCardStatus; priority: BoardCardPriority }
  'board:update': { workspaceId: string; id: string; projectId?: string | null; title?: string; description?: string; status?: BoardCardStatus; priority?: BoardCardPriority }
  'board:delete': { workspaceId: string; id: string }
  'projects:list': undefined
  'projects:add': { path: string; workspaceId?: string }
  'projects:browse': { path?: string }
  'projects:import-begin': { workspaceId: string; name: string; entries: Array<{ path: string; type: 'file' | 'directory'; size: number; executable?: boolean }> }
  'projects:import-chunk': { importId: string; index: number; offset: number; bytes: Uint8Array }
  'projects:import-finish': string
  'projects:import-cancel': string
  'projects:clone': { url: string; workspaceId?: string }
  'projects:create': { name: string; workspaceId?: string }
  'projects:worktrees': string
  'projects:worktreeSize': { projectId: string; taskId: string }
  'projects:cleanWorktree': { projectId: string; taskId: string; branch: string; accept?: import('./types').WorktreeSoftBlocker[]; fingerprint?: string }
  'projects:update': { id: string; worktreeProfile?: import('./types').WorktreeProfile; workspaceId?: string; monthlyTokenLimit?: number | null; monthlyCostLimitUsd?: number | null; finishOnPush?: boolean; shipPushes?: boolean; checkCommand?: string | null; setupCommand?: string | null; autoSetup?: boolean; autoShip?: boolean; shipBranch?: string | null }
  'projects:remove': string
  'projects:reveal': string
  'terminals:create': { projectId?: string; taskId?: string; cols: number; rows: number }
  'terminals:attach': string
  'terminals:dispose': string
  'terminals:write': { sessionId: string; data: string }
  'terminals:resize': { sessionId: string; cols: number; rows: number }
  'projects:git-status': string
  'projects:git-init': string
  'projects:branches': string
  'projects:github-owner': string
  'projects:origin-url': string
  'projects:files': { projectId: string }
  'projects:checkout': { projectId: string; branchName: string }
  'projects:create-branch': { projectId: string; branchName: string }
  'tasks:list': undefined
  'task-result-notices:list': { workspaceId: string; projectId?: string }
  'task-result-notices:seen': { workspaceId: string; noticeId: string }
  'task-result-notices:dismiss': { workspaceId: string; noticeId: string }
  'tasks:issues': string
  'tasks:events': string
  'tasks:events-page': TaskEventsRequest
  'tasks:media-token': string
  'tasks:media': string
  'tasks:diff': string
  'tasks:review-file': { taskId: string; path: string; fingerprint: string; viewed: boolean; completedHead?: string }
  'tasks:compare': { taskId: string; from: 'baseline' | 'base' | 'checkpoint'; checkpointId?: string; toCheckpointId?: string }
  'tasks:usage-turns': string
  'tasks:pipeline': string
  'tasks:issue-diff': { taskId: string; issueId: string }
  'tasks:start': import('./factories').SessionRouting & { branchOf?: Pick<import('./types').ConversationOrigin, 'taskId' | 'kind' | 'checkpointId' | 'sequence'>; kind?: TaskKind; parentTaskId?: string; dependsOn?: string[]; expectedFiles?: string[]; runTitle?: string; routingReason?: string; checkoutMode?: TaskCheckoutMode; startBase?: string; workspaceId?: string; projectId?: string; agentId: string; prompt: string; model?: string; reasoningEffort?: string; images?: TaskImageAttachment[]; attachments?: TaskFileAttachment[]; fileReferences?: string[]; crew?: import('./crews').CrewStartInput; workflow?: string }
  'crews:get': string
  'crews:message': import('./crews').CrewMessageInput
  'crews:answer': import('./crews').CrewAnswerInput
  'crews:choose': { taskId: string; pattern: import('./crews').CrewPattern }
  'crews:pick': { taskId: string; workerId: string }
  'crews:resolve': import('./crews').CrewResolveInput
  'crews:fix': import('./crews').CrewFixInput
  'workflows:list': string
  'factories:list': string
  'factories:get': { id: string }
  'factories:create': import('./factories').FactoryCreation
  'factories:select': import('./factories').FactoryVersion & { workspaceId: string }
  'factories:preview': import('./factories').FactoryDraft
  'factories:save': import('./factories').FactoryDraft
  'factories:generate': import('./factories').FactoryGeneration
  'factories:inspect': { files: import('./factories').FactoryFiles }
  'factories:install': { files: import('./factories').FactoryFiles }
  'factories:edit': { files: import('./factories').FactoryFiles; changes: import('./factories').FactoryEdit[] }
  'factories:delete': import('./factories').FactoryVersion
  'crews:skills': undefined
  'tasks:steer': import('./factories').SessionRouting & { questionId?: string; sourceTaskId?: string; runTarget?: { parentTaskId: string; stage: string; sessionId: string }; retryStage?: { stage: string; endedAt?: number }; gateOpenedAt?: number; gateDecision?: import('./factories').GateDecision; taskId: string; message: string; mode?: TaskSteerMode; model?: string; reasoningEffort?: string; media?: string[]; attachments?: TaskFileAttachment[]; targets?: string[] }
  'tasks:queue:remove': { taskId: string; id: string }
  'tasks:queue:edit': { taskId: string; id: string; message: string }
  'tasks:queue:steer': { taskId: string; id: string }
  'tasks:compact': string
  'tasks:cancel': string
  'tasks:finish-waiting': string
  'tasks:delete': string
  'tasks:triage': { taskId: string; read?: boolean; snoozedUntil?: number; activityAt: number }
  'tasks:handoff': string
  'tasks:checkpoints': string
  'tasks:checkpoint': string
  'tasks:restore': { taskId: string; checkpointId: string; mode: 'conversation' | 'files' | 'both' }
  'tasks:settle': string
  'tasks:updateBudget': { taskId: string; budget: import('./budget').RunBudgetSettings }
  'tasks:dismissQuestion': { taskId: string; questionId: string }
  'tasks:updateSessionNotes': { taskId: string; previousNotes: string; notes: string }
  'tasks:unarchive': string
  'tasks:viewing': { clientId: string; taskId: string; open: boolean }
  'tasks:rebase-dependencies': string
  'tasks:check-integration': string[]
  'tasks:merge-preview': string
  'tasks:approve': { taskId: string; preview: TaskMergePreview }
  'tasks:merge-and-push-preview': string
  'tasks:merge-and-push': { taskId: string; preview: TaskMergeAndPushPreview }
  'tasks:merge-conflict': { taskId: string; conflictId: string }
  'tasks:merge-conflict-save': { taskId: string; conflictId: string; path: string; contents: string; expectedContentsHash: string }
  'tasks:merge-conflict-complete': { taskId: string; conflictId: string }
  'tasks:merge-conflict-fix-agent': { taskId: string; conflictId: string }
  'tasks:merge-conflict-abort': { taskId: string; conflictId: string }
  'tasks:push-preview': string
  'tasks:push': { taskId: string; preview: TaskPushPreview }
  'tasks:sync-status': string
  'tasks:pull': { taskId: string; branch: string; localCommit: string; remoteCommit: string }
  'tasks:commit-local': { taskId: string; push: boolean; message?: string }
  'tasks:ship': { taskId: string; push?: boolean; message?: string }
  'tasks:undo-ship': string
  'tasks:run-checks': string
  'tasks:draft-commit-message': { taskId: string; message: string }
  'comments:list': string
  'comments:add': Pick<TaskComment, 'taskId' | 'file' | 'side' | 'lineNumber' | 'body'>
  'comments:remove': { taskId: string; id: string }
  'comments:send': string
  'github:credential-status': undefined
  'github:set-token': string
  'github:remove-token': undefined
  'github:pr-preview': string
  'github:open-pr': { taskId: string; preview: PullRequestPreview; title: string; description: string }
  'github:draft-pr-field': { taskId: string; field: PullRequestField; title: string; description: string }
  'github:open-pr-url': string
}

export type IpcChannel = keyof IpcRequests
export type IpcInvokeChannel = IpcChannel
export type IpcArgs<C extends IpcChannel> = undefined extends IpcRequests[C] ? [input?: IpcRequests[C]] : [IpcRequests[C]]
