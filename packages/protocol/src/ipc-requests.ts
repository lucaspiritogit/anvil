import type { UpdatableAgentId } from './agent-updates'
import type { AnalyticsRange, TaskEventsRequest, AgentAccountTarget, AgentAccountConnect, AgentAccountCallback, AgentRateLimitTarget, TaskFileAttachment, TaskImageAttachment, WallpaperUpload, PullRequestField, PullRequestPreview, Settings, WorkspacePreferences, TaskComment, TaskMergeAndPushPreview, TaskMergePreview, TaskPushPreview, ConnectionsConfigure, TaskCheckoutMode, TaskSteerMode } from './types'
import type { BrowserHostResponse } from './browser-host'
import type { PortExposeRequest } from './ports'

/** Shared domain request contracts for the runtime and HTTP clients. */
export interface IpcRequests {
  'app:machine-name': undefined
  'app:caffeine': undefined
  'app:update-state': undefined
  'app:update-check': { force?: boolean } | undefined
  'app:update-install': undefined
  'browser-host:register': { addresses: string[] }
  'browser-host:response': BrowserHostResponse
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
  'connections:configure': ConnectionsConfigure
  'workspaces:list': undefined
  'workspaces:snapshot': undefined
  'workspaces:create': string
  'workspaces:rename': { workspaceId: string; name: string }
  'workspaces:remove': string
  'workspaces:select': string
  'workspaces:preferences:get': string
  'workspaces:preferences:set': { workspaceId: string; patch: Partial<WorkspacePreferences> }
  'designs:list': string
  'designs:create': { workspaceId: string; name: string }
  'designs:rename': { workspaceId: string; designId: string; name: string }
  'designs:delete': { workspaceId: string; designId: string }
  'designs:open': { workspaceId: string; designId: string }
  'designs:canvas': { workspaceId: string; designId: string }
  'designs:activity': { workspaceId: string; designId: string }
  'designs:library': { workspaceId: string; designId: string }
  'designs:link': { workspaceId: string; designId: string; projectId: string | null }
  'designs:handoff': { workspaceId: string; designId: string; projectId: string; prompt: string; agentId: string; model?: string; reasoningEffort?: string }
  'designs:select': { workspaceId: string; designId: string; selection: import('./design').DesignSelection[]; sent?: boolean }
  'designs:frame': { workspaceId: string; designId: string; frameId: string }
  'designs:editElement': { workspaceId: string; designId: string; frameId: string; revision: string; operations: import('./design').DesignElementEdit[]; coalesce?: boolean }
  'designs:updateFrame': { workspaceId: string; designId: string; frameId: string; patch: import('./design').DesignFramePatch; coalesce?: boolean }
  'designs:deleteFrame': { workspaceId: string; designId: string; frameId: string }
  'designs:duplicateFrame': { workspaceId: string; designId: string; frameId: string }
  'designs:undo': { workspaceId: string; designId: string }
  'designs:redo': { workspaceId: string; designId: string }
  'designs:history': { workspaceId: string; designId: string }
  'designs:addPage': { workspaceId: string; designId: string; name: string }
  'designs:renamePage': { workspaceId: string; designId: string; pageId: string; name: string }
  'designs:deletePage': { workspaceId: string; designId: string; pageId: string }
  'designs:viewPage': { workspaceId: string; designId: string; pageId: string }
  'designs:export': { workspaceId: string; designId: string }
  'designs:exportPdf': { workspaceId: string; designId: string; pageId?: string; frameIds?: string[] }
  'designs:import': { workspaceId: string; bytes: Uint8Array; name?: string }
  'designs:addReferences': { workspaceId: string; designId: string; images: import('./types').TaskImageAttachment[]; place: boolean }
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
  'projects:list': undefined
  'projects:add': { path: string; workspaceId?: string }
  'projects:browse': { path?: string }
  'projects:import-begin': { workspaceId: string; name: string; entries: Array<{ path: string; type: 'file' | 'directory'; size: number; executable?: boolean }> }
  'projects:import-chunk': { importId: string; index: number; offset: number; bytes: Uint8Array }
  'projects:import-finish': string
  'projects:import-cancel': string
  'projects:clone': { url: string; workspaceId?: string }
  'projects:create': { name: string; workspaceId?: string }
  'projects:update': { id: string; workspaceId?: string; monthlyTokenLimit?: number | null; monthlyCostLimitUsd?: number | null; finishOnPush?: boolean; shipPushes?: boolean; checkCommand?: string | null; setupCommand?: string | null; autoSetup?: boolean; autoShip?: boolean; shipBranch?: string | null }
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
  'tasks:usage-turns': string
  'tasks:issue-diff': { taskId: string; issueId: string }
  'tasks:start': { checkoutMode?: TaskCheckoutMode; startBase?: string; workspaceId?: string; projectId?: string; designId?: string; agentId: string; prompt: string; model?: string; reasoningEffort?: string; images?: TaskImageAttachment[]; attachments?: TaskFileAttachment[]; fileReferences?: string[]; crew?: import('./crews').CrewStartInput }
  'crews:get': string
  'crews:message': import('./crews').CrewMessageInput
  'crews:answer': import('./crews').CrewAnswerInput
  'crews:choose': { taskId: string; pattern: import('./crews').CrewPattern }
  'crews:pick': { taskId: string; workerId: string }
  'crews:resolve': import('./crews').CrewResolveInput
  'crews:fix': import('./crews').CrewFixInput
  'crews:skills': undefined
  'tasks:steer': { taskId: string; message: string; mode?: TaskSteerMode; model?: string; reasoningEffort?: string; media?: string[]; attachments?: TaskFileAttachment[]; targets?: string[] }
  'tasks:queue:remove': { taskId: string; id: string }
  'tasks:queue:edit': { taskId: string; id: string; message: string }
  'tasks:queue:steer': { taskId: string; id: string }
  'tasks:compact': string
  'tasks:cancel': string
  'tasks:delete': string
  'tasks:settle': string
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
export type IpcSendChannel = 'terminals:write' | 'terminals:resize'
export type IpcInvokeChannel = IpcChannel
export type IpcArgs<C extends IpcChannel> = undefined extends IpcRequests[C] ? [input?: IpcRequests[C]] : [IpcRequests[C]]
