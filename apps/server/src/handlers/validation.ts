import type { FactoryEdit, FactoryModel, ModelStrategy } from '@anvil/protocol/factories'
import { normalizeKeybindings, SHORTCUTS } from '@anvil/protocol/keybindings'
import { MAX_SESSION_NOTES_LENGTH } from '@anvil/protocol/task-sessions'
import { MAX_SHIPPED_ARCHIVE_MINUTES } from '@anvil/protocol/task-settlement'
import { MAX_TASK_EVENT_PAGE_SIZE, MERGE_CONFLICT_MAX_FILE_BYTES, TASK_ATTACHMENT_LIMITS, TASK_IMAGE_LIMITS } from '@anvil/protocol/types'
import { MIN_FONT_SIZE, MAX_FONT_SIZE, OVERVIEW_COLOR_PATTERN, WALLPAPER_ID_PATTERN } from '@anvil/protocol/appearance'
import { parseTaskAttachments } from '@anvil/protocol/task-attachments'
import { hasTaskContent, parseTaskImages } from '@anvil/protocol/task-images'
import { isDiffThemeName } from '@anvil/protocol/diff-themes'
import type { IpcChannel, IpcRequests } from '@anvil/protocol/ipc-requests'
import type { BrowserToolContent, BrowserToolResult } from '@anvil/protocol/browser-tools'
import { BOARD_CARD_PRIORITIES, BOARD_CARD_STATUSES } from '@anvil/protocol/board'
import { CREW_PATTERNS, MAX_CREW_QUESTION_OPTIONS, MAX_CREW_QUESTIONS, isCrewRole, normalizeCrewDefaults, type CrewQuestionAnswer, type CrewSeat, type CrewStartInput, type CrewWorkflow } from '@anvil/protocol/crews'

// Contracts only check representation. Existence, ownership and task state belong to handlers.
type Check<T> = (value: unknown, field: string) => T

function invalid(field: string, expected: string): never {
  throw new Error(`Invalid IPC request: ${field} ${expected}`)
}

function text(max: number, nonblank = true, pattern?: RegExp): Check<string> {
  return (value, field) => {
    if (typeof value !== 'string' || value.length > max || value.includes('\0') ||
      (nonblank && !value.trim()) || (pattern && !pattern.test(value))) {
      invalid(field, `must be ${nonblank ? 'nonempty ' : ''}text of at most ${max} characters in the expected format`)
    }
    return value
  }
}

function number(min: number, max = Number.MAX_SAFE_INTEGER, integer = true): Check<number> {
  return (value, field) => {
    if (typeof value !== 'number' || !Number.isFinite(value) || value < min || value > max ||
      (integer && !Number.isSafeInteger(value))) invalid(field, `must be ${integer ? 'an integer' : 'a finite number'} between ${min} and ${max}`)
    return value
  }
}

const boolean: Check<boolean> = (value, field) => {
  if (typeof value !== 'boolean') invalid(field, 'must be a boolean')
  return value
}
const bytes = (max: number): Check<Uint8Array> => (value, field) => {
  if (!(value instanceof Uint8Array) || value.byteLength === 0 || value.byteLength > max) invalid(field, `must contain 1 to ${max} bytes`)
  return value
}
const optional = <T>(check: Check<T>): Check<T | undefined> => (value, field) => value === undefined ? undefined : check(value, field)
const nullable = <T>(check: Check<T>): Check<T | null> => (value, field) => value === null ? null : check(value, field)
const oneOf = <T extends string>(...values: T[]): Check<T> => (value, field) => {
  if (!values.includes(value as T)) invalid(field, `must be one of ${values.join(', ')}`)
  return value as T
}
function object<T extends object>(shape: { [K in keyof T]-?: Check<T[K]> }): Check<T> {
  return (value, field) => {
    if (!value || typeof value !== 'object' || Array.isArray(value) ||
      (Object.getPrototypeOf(value) !== Object.prototype && Object.getPrototypeOf(value) !== null)) invalid(field, 'must be an object')
    for (const key of Object.keys(value)) {
      if (!Object.hasOwn(shape, key)) invalid(`${field}.${key}`, 'is not allowed')
    }
    const result: Record<string, unknown> = {}
    for (const [key, check] of Object.entries(shape) as [string, Check<unknown>][]) {
      const parsed = check(Object.hasOwn(value, key) ? (value as Record<string, unknown>)[key] : undefined, `${field}.${key}`)
      if (parsed !== undefined) result[key] = parsed
    }
    return result as T
  }
}
const array = <T>(check: Check<T>, max: number): Check<T[]> => (value, field) => {
  if (!Array.isArray(value) || !value.length || value.length > max) invalid(field, `must be an array of 1 to ${max} items`)
  // Array.from checks sparse slots too.
  return Array.from(value, (item, index) => check(item, `${field}[${index}]`))
}
const none: Check<undefined> = (value, field) => {
  if (value !== undefined) invalid(field, 'does not accept a payload')
  return undefined
}
const id = text(128, true, /^[A-Za-z0-9][A-Za-z0-9_-]*$/)
const browserHostId = text(32, true, /^[a-f0-9]{32}$/)
const identifier = text(512, true, /^\S+$/)
const sha = text(64, true, /^(?:[a-fA-F0-9]{40}|[a-fA-F0-9]{64})$/)
const sha256 = text(64, true, /^[a-fA-F0-9]{64}$/)
const branch = text(1024, true, /^(?!-)[^\s\x00-\x1f\x7f]+$/)
const file: Check<string> = (value, field) => {
  const path = text(4096)(value, field)
  if (/^[\\/]|^[a-z]:/i.test(path) || /[\x00-\x1f\x7f]/.test(path) || path.split(/[\\/]/).some((part) => !part || part === '.' || part === '..')) {
    invalid(field, 'must be a relative diff file path')
  }
  return path
}
const crewSeat = object<CrewSeat>({ agentId: id, model: optional(text(512, false)), reasoningEffort: optional(identifier), lens: optional(text(64, true, /^[a-z0-9-]+$/)) })
const crewStart = object<CrewStartInput>({
  pattern: oneOf('auto', ...CREW_PATTERNS),
  workflow: object<CrewWorkflow>({
    roles: (value, field) => {
      if (!value || typeof value !== 'object' || Array.isArray(value)) invalid(field, 'must be an object')
      const roles: CrewWorkflow['roles'] = {}
      for (const [role, seats] of Object.entries(value as Record<string, unknown>)) {
        if (!isCrewRole(role)) invalid(`${field}.${role}`, 'must be a crew role')
        roles[role] = Array.isArray(seats) && seats.length === 0 ? [] : array(crewSeat, 12)(seats, `${field}.${role}`)
      }
      return roles
    },
    maxRounds: number(0, 10),
    budgetUsd: optional(number(0, 100_000, false)),
    maxParallelSessions: optional(number(1, 16)),
    auto: optional(boolean),
    confirmTriage: optional(boolean),
    reviewFix: optional(boolean),
    evalCommand: optional(text(2_000, true))
  })
})

const mergePreview = {
  sourceBranch: branch, targetBranch: branch, sourceCommit: sha, targetCommit: sha, commitCount: number(0)
}
const pushRemotePreview = {
  remote: oneOf('origin'), remoteTargetCommit: nullable(sha), remoteUrlHash: sha
}
const pushPreview = {
  targetBranch: branch, targetCommit: sha, ...pushRemotePreview
}

const settingsPatch = object<IpcRequests['settings:set']['patch']>({
  fontSize: optional(number(MIN_FONT_SIZE, MAX_FONT_SIZE)),
  overviewBackgroundMode: optional(oneOf('color', 'image')),
  overviewBackgroundColor: optional(text(7, true, OVERVIEW_COLOR_PATTERN)),
  overviewWallpaperId: optional(nullable(text(255, true, WALLPAPER_ID_PATTERN))),
  defaultAgentId: optional(id), defaultModel: optional(text(512, false)),
  chatLinkBrowser: optional(oneOf('anvil', 'system')),
  autoCompactContext: optional(boolean), contextCompactionThreshold: optional(number(1, 100, true)),
  shippedArchiveMinutes: optional(number(1, MAX_SHIPPED_ARCHIVE_MINUTES)),
  caffeineMode: optional(boolean),
  tailscaleHttps: optional(boolean),
  tailscaleHttpsPort: optional(number(1, 65535, true)),
  crewDefaults: optional((value, field) => {
    if (!value || typeof value !== 'object' || Array.isArray(value)) invalid(field, 'must be an object')
    const input = value as Record<string, unknown>
    crewStart({ pattern: 'single', workflow: input.workflow }, `${field}.workflow`)
    const presets = array((preset, presetField) => {
      const entry = object<{ name: string; pattern: CrewStartInput['pattern']; workflow: CrewWorkflow }>({ name: text(60), pattern: oneOf(...CREW_PATTERNS), workflow: (raw) => raw as CrewWorkflow })(preset, presetField)
      crewStart({ pattern: entry.pattern, workflow: entry.workflow }, presetField)
      return entry
    }, 20)
    const list = input.presets === undefined || (Array.isArray(input.presets) && input.presets.length === 0) ? [] : presets(input.presets, `${field}.presets`)
    return normalizeCrewDefaults({ workflow: input.workflow, presets: list, defaultWorkflow: input.defaultWorkflow })
  }),
  keybindings: optional((value, field) => {
    const shape: Record<string, Check<string | undefined>> = {}
    for (const shortcut of SHORTCUTS) shape[shortcut.id] = optional(text(128, false))
    const bindings = object(shape)(value, field)
    if (!bindings.toggleSidebar || !bindings.focusTaskComposer || !bindings.cycleThinking) invalid(field, 'is missing core shortcuts')
    return normalizeKeybindings(bindings)
  }),
  diffThemes: optional(object({
    dark: (value, field) => {
      if (!isDiffThemeName(value)) invalid(field, 'must name a diff theme')
      return value
    },
    light: (value, field) => {
      if (!isDiffThemeName(value)) invalid(field, 'must name a diff theme')
      return value
    }
  }))
})

const workspaceId = text(36, true, /^(default|[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/)
const workspaceName = text(80, true, /^[^\x00-\x1f\x7f]+$/)
const stringRecord: Check<Record<string, string>> = (value, field) => {
  if (!value || typeof value !== 'object' || Array.isArray(value) || Object.keys(value).length > 2000) invalid(field, 'must be a string record')
  return Object.fromEntries(Object.entries(value).map(([key, entry]) => [text(1024, false)(key, field), text(1024, false)(entry, field)]))
}
const composer = object({
  agentId: text(128, false),
  modelsByAgent: stringRecord,
  reasoningByAgentModel: stringRecord
})

const factoryVersion = { id: text(255), revision: text(64, true, /^[a-f0-9]{64}$/) }
const sessionRouting = { sessionMode: optional(oneOf('auto', 'chat', 'factory')), factoryId: optional(factoryVersion.id) }
const factoryEdits: Check<Record<string, string>> = (value, field) => {
  if (!value || typeof value !== 'object' || Array.isArray(value) || Object.keys(value).length > 2000) invalid(field, 'must be a file map')
  return Object.fromEntries(Object.entries(value).map(([path, contents]) =>
    [text(1024)(path, field), text(4 * 1024 * 1024, false)(contents, field)]))
}

const factoryModel = object<FactoryModel>({ agentId: id, model: text(512), reasoningEffort: optional(identifier) })
const factoryEditKinds = {
  description: object<Extract<FactoryEdit, { kind: 'description' }>>({ kind: oneOf('description'), description: text(20_000, false) }),
  strategy: object<Extract<FactoryEdit, { kind: 'strategy' }>>({
    kind: oneOf('strategy'),
    strategy: object<ModelStrategy>({
      profile: oneOf('custom', 'economy', 'balanced', 'quality'),
      economy: optional(factoryModel), standard: optional(factoryModel), strong: optional(factoryModel), escalate: optional(boolean)
    })
  }),
  'stage-model': object<Extract<FactoryEdit, { kind: 'stage-model' }>>({ kind: oneOf('stage-model'), stage: text(255), model: optional(factoryModel) }),
  'stage-tier': object<Extract<FactoryEdit, { kind: 'stage-tier' }>>({ kind: oneOf('stage-tier'), stage: text(255), tier: optional(oneOf('economy', 'standard', 'strong')) }),
  'worker-model': object<Extract<FactoryEdit, { kind: 'worker-model' }>>({ kind: oneOf('worker-model'), worker: text(255), model: optional(factoryModel) })
}
const factoryEdit: Check<FactoryEdit> = (value, field) => {
  const kind = value && typeof value === 'object' ? (value as { kind?: unknown }).kind : undefined
  if (typeof kind !== 'string' || !Object.hasOwn(factoryEditKinds, kind)) invalid(field, 'must be a factory change')
  return factoryEditKinds[kind as FactoryEdit['kind']](value, field)
}

const contracts: { [C in IpcChannel]: Check<IpcRequests[C]> } = {
  'app:machine-name': none,
  'app:caffeine': none,
  'app:update-state': none,
  'app:update-check': optional(object({ force: optional(boolean) })),
  'app:update-install': none,
  'ports:list': none,
  'ports:expose': object({
    port: number(1, 65535),
    taskId: optional(id),
    label: optional(text(80, true, /^[^\x00-\x1f\x7f]+$/)),
    createdBy: optional(oneOf('user', 'browser')),
    publish: optional(boolean)
  }),
  'ports:stop': object({ port: number(1, 65535) }),
  'browser-host:register': object({ addresses: array(text(64, true, /^[0-9a-f:.]+$/i), 32) }),
  'browser-host:poll': object({ hostId: browserHostId }),
  'browser-host:answer': object({
    hostId: browserHostId,
    requestId: id,
    result: object<BrowserToolResult>({
      isError: optional(boolean),
      content: array((value, field): BrowserToolContent => (value as { type?: unknown } | null)?.type === 'image'
        ? object({ type: oneOf('image'), data: text(16 * 1024 * 1024), mimeType: oneOf('image/png') })(value, field)
        : object({ type: oneOf('text'), text: text(1024 * 1024, false) })(value, field), 4)
    })
  }),
  'wallpapers:directory': optional(workspaceId),
  'wallpapers:list': optional(workspaceId),
  'wallpapers:import': object({ path: text(4096), workspaceId: optional(workspaceId) }),
  'wallpapers:upload': object({
    filename: text(255, true, WALLPAPER_ID_PATTERN),
    mimeType: oneOf('image/png', 'image/jpeg', 'image/webp'),
    bytes: bytes(10 * 1024 * 1024),
    workspaceId: optional(workspaceId)
  }),
  'wallpapers:read': (value, field) => typeof value === 'string'
    ? text(255, true, WALLPAPER_ID_PATTERN)(value, field)
    : object({ workspaceId, id: text(255, true, WALLPAPER_ID_PATTERN) })(value, field),
  'workspaces:list': none,
  'workspaces:snapshot': none,
  'workspaces:create': workspaceName,
  'workspaces:rename': object({ workspaceId, name: workspaceName }),
  'workspaces:remove': workspaceId,
  'workspaces:select': workspaceId,
  'workspaces:preferences:get': workspaceId,
  'workspaces:preferences:set': object({ workspaceId, patch: object({ composer: optional(composer), lastProjectId: optional(nullable(id)) }) }),
  'settings:get': optional(workspaceId),
  'settings:set': object({ workspaceId, patch: settingsPatch }),
  'connections:status': optional(workspaceId),
  'connections:test': workspaceId,
  'connections:configure': object({ workspaceId, tailscaleHttps: optional(boolean), tailscaleHttpsPort: optional(number(1, 65535, true)) }),
  'accounts:status': object({ workspaceId, agentId: oneOf('codex', 'openrouter', 'claude', 'antigravity') }),
  'accounts:rate-limits': object({ workspaceId, agentId: oneOf('codex', 'claude', 'antigravity') }),
  'accounts:disconnect': object({ workspaceId, agentId: oneOf('codex', 'openrouter', 'claude', 'antigravity') }),
  'accounts:cancel': object({ workspaceId, agentId: oneOf('codex', 'openrouter', 'claude', 'antigravity'), sessionId: id }),
  'accounts:codex-callback': object({ workspaceId, agentId: oneOf('codex'), sessionId: id, callbackUrl: text(8192) }),
  'accounts:connect': (value, field) => {
    const input = object<IpcRequests['accounts:connect']>({ workspaceId, agentId: oneOf('codex', 'openrouter', 'claude', 'antigravity'), method: oneOf('apiKey', 'chatgpt', 'deviceAuth', 'native', 'console'), apiKey: optional(text(8192, true, /^[^\s]+$/)) })(value, field)
    if (input.agentId === 'codex'
      ? !['apiKey', 'chatgpt', 'deviceAuth'].includes(input.method)
      : input.agentId === 'openrouter' ? input.method !== 'apiKey'
      : input.method !== 'native' && !(input.agentId === 'claude' && input.method === 'console')) invalid(field, 'has an unsupported agent login method')
    if ((input.method === 'apiKey') !== (input.apiKey !== undefined)) invalid(field, 'requires a key only for API key login')
    return input
  },
  'agents:list': none,
  'agents:models': object({ agentId: id, workspaceId: optional(id) }),
  'agents:versions': none,
  'agents:commands': object({ agentId: id, workspaceId: optional(id), projectId: optional(id), taskId: optional(id) }),
  'agents:update-state': none,
  'agents:update-check': optional(object({ force: optional(boolean) })),
  'agents:update-install': object({ agentId: oneOf('codex', 'claude') }),
  'analytics:get': (value, field) => {
    const range = object<IpcRequests['analytics:get']>({
      startAt: number(Number.MIN_SAFE_INTEGER),
      endAt: number(Number.MIN_SAFE_INTEGER)
    })(value, field)
    if (range.endAt <= range.startAt) invalid(field, 'must have an endAt after startAt')
    return range
  },
  'board:list': workspaceId,
  'board:create': object({
    workspaceId, projectId: optional(id), title: text(500), description: optional(text(20_000, false)),
    status: oneOf(...BOARD_CARD_STATUSES), priority: oneOf(...BOARD_CARD_PRIORITIES)
  }),
  'board:update': object({
    workspaceId, id, projectId: optional(nullable(id)), title: optional(text(500)), description: optional(text(20_000, false)),
    status: optional(oneOf(...BOARD_CARD_STATUSES)), priority: optional(oneOf(...BOARD_CARD_PRIORITIES))
  }),
  'board:delete': object({ workspaceId, id }),
  'projects:list': none,
  'projects:add': object({ path: text(4096), workspaceId: optional(workspaceId) }),
  'projects:browse': object({ path: optional(text(4096)) }),
  'projects:import-begin': object({ workspaceId, name: text(255), entries: array(object({ path: text(1024), type: oneOf('file', 'directory'), size: number(0, 16 * 1024 * 1024 * 1024), executable: optional(boolean) }), 20_000) }),
  'projects:import-chunk': object({ importId: id, index: number(0, 19_999), offset: number(0, 16 * 1024 * 1024 * 1024), bytes: bytes(4 * 1024 * 1024) }),
  'projects:import-finish': id,
  'projects:import-cancel': id,
  'projects:clone': object({ url: text(2048), workspaceId: optional(workspaceId) }),
  'projects:create': object({ name: text(64), workspaceId: optional(workspaceId) }),
  'projects:worktrees': id,
  'projects:worktreeSize': object({ projectId: id, taskId: id }),
  'projects:cleanWorktree': object({ projectId: id, taskId: id, branch: text(1024),
    accept: optional((value, field) => Array.isArray(value) && !value.length ? [] : array(oneOf('uncommitted', 'awaiting'), 2)(value, field)),
    fingerprint: optional(text(64, true, /^[a-f0-9]{64}$/)) }),
  'projects:update': object({ id, worktreeProfile: optional(object({ base: optional(text(1024)), commands: optional(array(text(2000), 12)), cleanup: oneOf('archive', 'manual', 'merged'), retainDays: number(0, 365) })), workspaceId: optional(workspaceId), monthlyTokenLimit: optional(nullable(number(0))), monthlyCostLimitUsd: optional(nullable(number(0, Number.MAX_SAFE_INTEGER, false))), finishOnPush: optional(boolean), shipPushes: optional(boolean), checkCommand: optional(nullable(text(2_000))), setupCommand: optional(nullable(text(2_000))), autoSetup: optional(boolean), autoShip: optional(boolean), shipBranch: optional(nullable(text(255))) }),
  'projects:remove': id,
  'projects:reveal': id,
  'terminals:create': object({ projectId: optional(id), taskId: optional(id), cols: number(2, 500), rows: number(1, 300) }),
  'terminals:attach': id,
  'terminals:dispose': id,
  'terminals:write': object({ sessionId: id, data: (value, field) => {
    if (typeof value !== 'string' || value.length > 65536) invalid(field, 'must be text of at most 65536 characters')
    return value
  } }),
  'terminals:resize': object({ sessionId: id, cols: number(2, 500), rows: number(1, 300) }),
  'projects:git-status': id,
  'projects:git-init': id,
  'projects:branches': id,
  'projects:github-owner': id,
  'projects:origin-url': id,
  'projects:files': object({ projectId: id }),
  'projects:checkout': object({ projectId: id, branchName: text(1024) }),
  'projects:create-branch': object({ projectId: id, branchName: text(1024) }),
  'tasks:list': none,
  'task-result-notices:list': object({ workspaceId, projectId: optional(id) }),
  'task-result-notices:seen': object({ workspaceId, noticeId: id }),
  'task-result-notices:dismiss': object({ workspaceId, noticeId: id }),
  'tasks:issues': id,
  'tasks:events': id,
  'tasks:events-page': (value, field) => {
    const cursor = object({ taskId: id, sequence: number(1) })
    const request = object({ taskId: id, limit: optional(number(1, MAX_TASK_EVENT_PAGE_SIZE)), before: optional(cursor), after: optional(cursor) })(value, field)
    if (request.before && request.after) invalid(field, 'must specify only one event cursor')
    if ([request.before, request.after].some((bound) => bound && bound.taskId !== request.taskId)) {
      invalid(field, 'cursor must belong to the requested task')
    }
    return request
  },
  'tasks:media-token': id,
  'tasks:media': id,
  'tasks:diff': id,
  'tasks:review-file': object({ taskId: id, path: file, fingerprint: identifier, viewed: boolean, completedHead: optional(sha) }),
  'tasks:compare': object({ taskId: id, from: oneOf('baseline', 'base', 'checkpoint'), checkpointId: optional(id), toCheckpointId: optional(id) }),
  'tasks:usage-turns': id,
  'tasks:pipeline': id,
  'tasks:issue-diff': object({ taskId: id, issueId: id }),
  'tasks:start': (value, field) => {
    const input = object<IpcRequests['tasks:start']>({ ...sessionRouting, branchOf: optional(object({ taskId: id, kind: oneOf('fork', 'side', 'implementation'), checkpointId: optional(id), sequence: optional(number(1)) })), kind: optional(oneOf('task', 'session')), parentTaskId: optional(id), dependsOn: optional(array(id, 10)), expectedFiles: optional(array(text(1024), 64)), runTitle: optional(text(60, false)), routingReason: optional(text(240, false)), checkoutMode: optional(oneOf('worktree', 'local')), startBase: optional(branch), workspaceId: optional(id), projectId: optional(id), agentId: id, prompt: text(100_000, false), model: optional(text(512, false)), reasoningEffort: optional(identifier), images: optional(parseTaskImages), attachments: optional(parseTaskAttachments), fileReferences: optional(array(text(4096), 1000)), crew: optional(crewStart), workflow: optional(text(270)) })(value, field)
    const combinedCount = (input.images?.length ?? 0) + (input.attachments?.length ?? 0)
    if (combinedCount > TASK_ATTACHMENT_LIMITS.count) invalid(field, `must have at most ${TASK_ATTACHMENT_LIMITS.count} attachments in total`)
    const combinedBytes = [...(input.images ?? []), ...(input.attachments ?? [])].reduce((sum, entry) => sum + entry.bytes.byteLength, 0)
    if (combinedBytes > TASK_ATTACHMENT_LIMITS.totalBytes) invalid(field, 'combined attachment bytes must be at most 20 MiB')
    const emptySession = input.kind === 'session' && input.runTitle?.trim() && !input.fileReferences?.length && !input.parentTaskId && !input.factoryId
    if (!emptySession && !hasTaskContent(input.prompt, input.images, input.attachments)) invalid(field, 'requires a prompt or an image or attachment')
    return input
  },
  'crews:get': id,
  'crews:message': object({ taskId: id, text: text(100_000), targets: optional(array(id, 64)) }),
  'crews:answer': (value, field) => value && typeof value === 'object' && Object.hasOwn(value, 'answers')
    ? object<{ taskId: string; answers: CrewQuestionAnswer[] }>({
      taskId: id,
      answers: (answers, name) => {
        const parsed = array(object<CrewQuestionAnswer>({ itemId: id, option: optional(number(0, MAX_CREW_QUESTION_OPTIONS - 1)), reply: optional(text(100_000)) }), MAX_CREW_QUESTIONS * 4)(answers, name)
        parsed.forEach((answer, index) => {
          if ((answer.option === undefined) === (answer.reply === undefined)) invalid(`${name}[${index}]`, 'needs exactly one of option or reply')
        })
        return parsed
      }
    })(value, field)
    : object<{ taskId: string; itemId: string; reply: string }>({ taskId: id, itemId: id, reply: text(100_000) })(value, field),
  'crews:choose': object({ taskId: id, pattern: oneOf(...CREW_PATTERNS) }),
  'crews:pick': object({ taskId: id, workerId: id }),
  'crews:resolve': object({ taskId: id, keys: array(text(200), 500), state: oneOf('open', 'dismissed') }),
  'crews:fix': object({ taskId: id, keys: array(text(200), 500) }),
  'workflows:list': id,
  'factories:list': id,
  'factories:get': object({ id: factoryVersion.id }),
  'factories:create': object({ name: text(100), source: optional(object(factoryVersion)) }),
  'factories:select': object({ workspaceId: id, ...factoryVersion }),
  'factories:preview': object({ ...factoryVersion, edits: factoryEdits }),
  'factories:save': object({ ...factoryVersion, edits: factoryEdits }),
  'factories:generate': object({ workspaceId: id, prompt: text(4_000), agentId: id, model: optional(text(512)), reasoningEffort: optional(identifier), files: optional(factoryEdits) }),
  'factories:inspect': object({ files: factoryEdits }),
  'factories:install': object({ files: factoryEdits }),
  'factories:edit': object({ files: factoryEdits, changes: array(factoryEdit, 200) }),
  'factories:delete': object(factoryVersion),
  'crews:skills': none,
  'tasks:steer': object({ ...sessionRouting, questionId: optional(id), sourceTaskId: optional(id), runTarget: optional(object({ parentTaskId: id, stage: text(1024), sessionId: text(1024) })), retryStage: optional(object({ stage: text(1024), endedAt: optional(number(0)) })), gateOpenedAt: optional(number(0)), gateDecision: optional(oneOf('approve', 'revise', 'stop')), taskId: id, message: text(100_000), mode: optional(oneOf('steer', 'queue')), model: optional(text(512)), reasoningEffort: optional(identifier), media: optional(array(text(64, true, /^[a-f0-9]{64}$/), TASK_IMAGE_LIMITS.count)), attachments: optional(parseTaskAttachments), targets: optional(array(id, 64)) }),
  'tasks:queue:remove': object({ taskId: id, id }),
  'tasks:queue:edit': object({ taskId: id, id, message: text(100_000) }),
  'tasks:queue:steer': object({ taskId: id, id }),
  'tasks:compact': id,
  'tasks:cancel': id,
  'tasks:finish-waiting': id,
  'tasks:delete': id,
  'tasks:triage': object({ taskId: id, read: optional(boolean), snoozedUntil: optional(number(0, 8640000000000000)), activityAt: number(0) }),
  'tasks:handoff': id,
  'tasks:checkpoints': id,
  'tasks:checkpoint': id,
  'tasks:restore': object({ taskId: id, checkpointId: id, mode: oneOf('conversation', 'files', 'both') }),
  'tasks:settle': id,
  'tasks:updateBudget': object({
    taskId: id,
    budget: object({
      maxTokens: optional(number(1)), maxWorkers: optional(number(1)), maxIterations: optional(number(1, 64)),
      maxUsd: optional(number(0.000001, 1e9, false)), usdPerMillion: optional(number(0.000001, 1e9, false))
    })
  }),
  'tasks:dismissQuestion': object({ taskId: id, questionId: id }),
  'tasks:updateSessionNotes': object({
    taskId: id,
    previousNotes: text(MAX_SESSION_NOTES_LENGTH, false),
    notes: text(MAX_SESSION_NOTES_LENGTH, false)
  }),
  'tasks:unarchive': id,
  'tasks:viewing': object({ clientId: id, taskId: id, open: boolean }),
  'tasks:rebase-dependencies': id,
  'tasks:check-integration': array(id, 256),
  'tasks:merge-preview': id,
  'tasks:approve': object({ taskId: id, preview: object(mergePreview) }),
  'tasks:merge-and-push-preview': id,
  'tasks:merge-and-push': object({ taskId: id, preview: object({ ...mergePreview, ...pushRemotePreview }) }),
  'tasks:merge-conflict': object({ taskId: id, conflictId: id }),
  'tasks:merge-conflict-save': object({
    taskId: id,
    conflictId: id,
    path: file,
    contents: text(MERGE_CONFLICT_MAX_FILE_BYTES, false),
    expectedContentsHash: sha256
  }),
  'tasks:merge-conflict-complete': object({ taskId: id, conflictId: id }),
  'tasks:merge-conflict-fix-agent': object({ taskId: id, conflictId: id }),
  'tasks:merge-conflict-abort': object({ taskId: id, conflictId: id }),
  'tasks:push-preview': id,
  'tasks:sync-status': id,
  'tasks:pull': object({ taskId: id, branch, localCommit: sha, remoteCommit: sha }),
  'tasks:commit-local': object({ taskId: id, push: boolean, message: optional(text(65_536)) }),
  'tasks:ship': object({ taskId: id, push: optional(boolean), message: optional(text(65_536)) }),
  'tasks:undo-ship': id,
  'tasks:run-checks': id,
  'tasks:draft-commit-message': object({ taskId: id, message: text(65_536, false) }),
  'tasks:push': object({ taskId: id, preview: object(pushPreview) }),
  'comments:list': id,
  'comments:add': object({ taskId: id, file, side: oneOf('additions', 'deletions'), lineNumber: number(1), body: text(20_000) }),
  'comments:remove': object({ taskId: id, id }),
  'comments:send': id,
  'github:credential-status': none,
  'github:set-token': text(1024),
  'github:remove-token': none,
  'github:pr-preview': id,
  'github:open-pr': object({ taskId: id, preview: object({
    ...mergePreview, repository: text(256, true, /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/), remote: oneOf('origin'), remoteTargetCommit: sha, account: id
  }), title: text(256), description: text(65_536, false) }),
  'github:draft-pr-field': object({ taskId: id, field: oneOf('title', 'description'), title: text(256, false), description: text(65_536, false) }),
  'github:open-pr-url': text(2048)
}

export function validateIpcRequest<C extends IpcChannel>(channel: C, args: unknown[]): IpcRequests[C] {
  if (args.length > 1) invalid(channel, 'accepts at most one payload')
  return contracts[channel](args[0], channel)
}
