import { MAX_TASK_EVENT_PAGE_SIZE, MERGE_CONFLICT_MAX_FILE_BYTES, TASK_ATTACHMENT_LIMITS, TASK_IMAGE_LIMITS } from '@anvil/protocol/types'
import { MIN_FONT_SIZE, MAX_FONT_SIZE, OVERVIEW_COLOR_PATTERN, WALLPAPER_ID_PATTERN } from '@anvil/protocol/appearance'
import { parseTaskAttachments } from '@anvil/protocol/task-attachments'
import { hasTaskContent, parseTaskImages } from '@anvil/protocol/task-images'
import { isOllamaBaseUrl } from '@anvil/protocol/memory-settings'
import { isDiffThemeName } from '@anvil/protocol/diff-themes'
import type { IpcChannel, IpcRequests } from '@anvil/protocol/ipc-requests'
import { DESIGN_BUNDLE_MAX_BYTES, DESIGN_EDIT_ATTRIBUTES, DESIGN_MOVE_POSITIONS, type DesignElementEdit } from '@anvil/protocol/design'
import { DESIGN_PDF_MAX_FRAMES } from '@anvil/protocol/browser-host'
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
  memoryEnabled: optional(boolean),
  memoryEmbeddingModel: optional(identifier),
  ollamaBaseUrl: optional((value, field) => {
    if (!isOllamaBaseUrl(value)) invalid(field, 'must be an HTTP or HTTPS base URL without credentials, query, or fragment')
    return value
  }),
  fontSize: optional(number(MIN_FONT_SIZE, MAX_FONT_SIZE)),
  overviewBackgroundMode: optional(oneOf('color', 'image')),
  overviewBackgroundColor: optional(text(7, true, OVERVIEW_COLOR_PATTERN)),
  overviewWallpaperId: optional(nullable(text(255, true, WALLPAPER_ID_PATTERN))),
  defaultAgentId: optional(id), defaultModel: optional(text(512, false)),
  chatLinkBrowser: optional(oneOf('anvil', 'system')),
  autoCompactContext: optional(boolean), contextCompactionThreshold: optional(number(1, 100, true)),
  caffeineMode: optional(boolean),
  allowOtherDevices: optional(boolean),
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
  keybindings: optional(object({ toggleSidebar: text(128, false), focusTaskComposer: text(128, false), cycleThinking: text(128, false) })),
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
const elementId = text(12, true, /^\d+$/)
const styleRecord: Check<Record<string, string | null>> = (value, field) => {
  if (!value || typeof value !== 'object' || Array.isArray(value) || !Object.keys(value).length || Object.keys(value).length > 50) invalid(field, 'must map 1 to 50 CSS properties to values')
  return Object.fromEntries(Object.entries(value).map(([key, entry]) => [text(64)(key, field), nullable(text(500, false))(entry, `${field}.${key}`)]))
}
const elementEdits: { [K in DesignElementEdit['type']]: Check<Extract<DesignElementEdit, { type: K }>> } = {
  setText: object({ type: oneOf('setText'), target: elementId, text: text(20_000, false), child: optional(number(0, 10_000)), slot: optional(text(64, true, /^[a-z][a-z0-9-]*$/)) }),
  setStyle: object({ type: oneOf('setStyle'), target: elementId, styles: styleRecord }),
  setAttribute: object({ type: oneOf('setAttribute'), target: elementId, name: oneOf(...DESIGN_EDIT_ATTRIBUTES), value: nullable(text(2_000, false)) }),
  move: object({ type: oneOf('move'), target: elementId, reference: elementId, position: oneOf(...DESIGN_MOVE_POSITIONS) }),
  remove: object({ type: oneOf('remove'), target: elementId }),
  duplicate: object({ type: oneOf('duplicate'), target: elementId })
}
const elementEdit: Check<DesignElementEdit> = (value, field) => {
  const type = oneOf(...Object.keys(elementEdits) as DesignElementEdit['type'][])((value as { type?: unknown } | null)?.type, `${field}.type`)
  return elementEdits[type](value, field)
}
const composer = object({
  agentId: text(128, false),
  modelsByAgent: stringRecord,
  reasoningByAgentModel: stringRecord
})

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
  'browser-host:response': (value, field) => {
    if (!value || typeof value !== 'object' || Array.isArray(value)) invalid(field, 'must be a browser host response')
    const response = value as Record<string, unknown>
    const base = { type: oneOf('anvil-browser-host-response'), requestId: id, ok: boolean }
    return response.ok === true
      ? object({ ...base, connection: optional(object({ url: text(2048), headers: stringRecord })),
        render: optional(object({ png: optional(text(30_000_000, true)), result: optional(text(2_000_000, true)) })),
        pdf: optional(object({ pdf: text(30_000_000, true) })) })(value, field) as IpcRequests['browser-host:response']
      : object({ ...base, error: text(4096) })(value, field) as IpcRequests['browser-host:response']
  },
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
  'designs:list': workspaceId,
  'designs:create': object({ workspaceId, name: workspaceName }),
  'designs:rename': object({ workspaceId, designId: id, name: workspaceName }),
  'designs:delete': object({ workspaceId, designId: id }),
  'designs:open': object({ workspaceId, designId: id }),
  'designs:canvas': object({ workspaceId, designId: id }),
  'designs:activity': object({ workspaceId, designId: id }),
  'designs:library': object({ workspaceId, designId: id }),
  'designs:link': object({ workspaceId, designId: id, projectId: nullable(id) }),
  'designs:handoff': object({ workspaceId, designId: id, projectId: id, prompt: text(100_000),
    agentId: id, model: optional(text(512, false)), reasoningEffort: optional(identifier) }),
  'designs:select': object({ workspaceId, designId: id, selection: array(object({
    frameId: id, frameName: text(200), selector: text(2_000), tag: text(64), text: text(500, false), html: text(4_000, false),
    box: object({ x: number(-1e6, 1e6, false), y: number(-1e6, 1e6, false), width: number(0, 1e6, false), height: number(0, 1e6, false) }),
    source: optional(elementId), component: optional(text(200)), inComponent: optional(boolean), textOnly: optional(boolean), offset: optional(boolean)
  }), 50), sent: optional(boolean) }),
  'designs:frame': object({ workspaceId, designId: id, frameId: id }),
  'designs:editElement': object({ workspaceId, designId: id, frameId: id, revision: text(64, true, /^[a-f0-9]+$/), operations: array(elementEdit, 100), coalesce: optional(boolean) }),
  'designs:updateFrame': object({ workspaceId, designId: id, frameId: id, patch: object({
    name: optional(text(200, true, /^[^\x00-\x1f\x7f]+$/)), x: optional(number(-1e6, 1e6, false)), y: optional(number(-1e6, 1e6, false)),
    width: optional(number(1, 20_000, false)), height: optional(number(1, 20_000, false))
  }), coalesce: optional(boolean) }),
  'designs:deleteFrame': object({ workspaceId, designId: id, frameId: id }),
  'designs:undo': object({ workspaceId, designId: id }),
  'designs:redo': object({ workspaceId, designId: id }),
  'designs:history': object({ workspaceId, designId: id }),
  'designs:duplicateFrame': object({ workspaceId, designId: id, frameId: id }),
  'designs:addPage': object({ workspaceId, designId: id, name: workspaceName }),
  'designs:renamePage': object({ workspaceId, designId: id, pageId: id, name: workspaceName }),
  'designs:deletePage': object({ workspaceId, designId: id, pageId: id }),
  'designs:viewPage': object({ workspaceId, designId: id, pageId: id }),
  'designs:export': object({ workspaceId, designId: id }),
  'designs:exportPdf': object({ workspaceId, designId: id, pageId: optional(id), frameIds: optional(array(id, DESIGN_PDF_MAX_FRAMES)) }),
  'designs:import': object({ workspaceId, bytes: bytes(DESIGN_BUNDLE_MAX_BYTES), name: optional(workspaceName) }),
  'designs:addReferences': object({ workspaceId, designId: id, images: parseTaskImages, place: boolean }),
  'workspaces:preferences:set': object({ workspaceId, patch: object({ composer: optional(composer), lastProjectId: optional(nullable(id)) }) }),
  'settings:get': optional(workspaceId),
  'settings:set': object({ workspaceId, patch: settingsPatch }),
  'connections:status': optional(workspaceId),
  'connections:configure': object({ workspaceId, allowOtherDevices: boolean, tailscaleHttps: optional(boolean), tailscaleHttpsPort: optional(number(1, 65535, true)), password: optional(text(1024)) }),
  'accounts:status': object({ workspaceId, agentId: oneOf('codex', 'opencode', 'claude', 'antigravity') }),
  'accounts:rate-limits': object({ workspaceId, agentId: oneOf('codex', 'claude', 'antigravity') }),
  'accounts:disconnect': object({ workspaceId, agentId: oneOf('codex', 'opencode', 'claude', 'antigravity') }),
  'accounts:cancel': object({ workspaceId, agentId: oneOf('codex', 'opencode', 'claude', 'antigravity'), sessionId: id }),
  'accounts:codex-callback': object({ workspaceId, agentId: oneOf('codex'), sessionId: id, callbackUrl: text(8192) }),
  'accounts:connect': (value, field) => {
    const input = object<IpcRequests['accounts:connect']>({ workspaceId, agentId: oneOf('codex', 'opencode', 'claude', 'antigravity'), method: oneOf('apiKey', 'chatgpt', 'deviceAuth', 'native'), apiKey: optional(text(8192, true, /^[^\s]+$/)) })(value, field)
    if (input.agentId === 'codex'
      ? !['apiKey', 'chatgpt', 'deviceAuth'].includes(input.method)
      : input.method !== 'native') invalid(field, 'has an unsupported agent login method')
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
  'projects:list': none,
  'projects:add': object({ path: text(4096), workspaceId: optional(workspaceId) }),
  'projects:browse': object({ path: optional(text(4096)) }),
  'projects:import-begin': object({ workspaceId, name: text(255), entries: array(object({ path: text(1024), type: oneOf('file', 'directory'), size: number(0, 16 * 1024 * 1024 * 1024), executable: optional(boolean) }), 20_000) }),
  'projects:import-chunk': object({ importId: id, index: number(0, 19_999), offset: number(0, 16 * 1024 * 1024 * 1024), bytes: bytes(4 * 1024 * 1024) }),
  'projects:import-finish': id,
  'projects:import-cancel': id,
  'projects:clone': object({ url: text(2048), workspaceId: optional(workspaceId) }),
  'projects:create': object({ name: text(64), workspaceId: optional(workspaceId) }),
  'projects:update': object({ id, workspaceId: optional(workspaceId), monthlyTokenLimit: optional(nullable(number(0))), monthlyCostLimitUsd: optional(nullable(number(0, Number.MAX_SAFE_INTEGER, false))), finishOnPush: optional(boolean), shipPushes: optional(boolean), checkCommand: optional(nullable(text(2_000))), setupCommand: optional(nullable(text(2_000))), autoSetup: optional(boolean), autoShip: optional(boolean), shipBranch: optional(nullable(text(255))) }),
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
  'tasks:usage-turns': id,
  'tasks:issue-diff': object({ taskId: id, issueId: id }),
  'tasks:start': (value, field) => {
    const input = object<IpcRequests['tasks:start']>({ checkoutMode: optional(oneOf('worktree', 'local')), startBase: optional(branch), workspaceId: optional(id), projectId: optional(id), designId: optional(id), agentId: id, prompt: text(100_000, false), model: optional(text(512, false)), reasoningEffort: optional(identifier), images: optional(parseTaskImages), attachments: optional(parseTaskAttachments), fileReferences: optional(array(text(4096), 1000)), crew: optional(crewStart) })(value, field)
    const combinedCount = (input.images?.length ?? 0) + (input.attachments?.length ?? 0)
    if (combinedCount > TASK_ATTACHMENT_LIMITS.count) invalid(field, `must have at most ${TASK_ATTACHMENT_LIMITS.count} attachments in total`)
    const combinedBytes = [...(input.images ?? []), ...(input.attachments ?? [])].reduce((sum, entry) => sum + entry.bytes.byteLength, 0)
    if (combinedBytes > TASK_ATTACHMENT_LIMITS.totalBytes) invalid(field, 'combined attachment bytes must be at most 20 MiB')
    if (!hasTaskContent(input.prompt, input.images, input.attachments)) invalid(field, 'requires a prompt or an image or attachment')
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
  'crews:skills': none,
  'tasks:steer': object({ taskId: id, message: text(100_000), mode: optional(oneOf('steer', 'queue')), model: optional(text(512)), reasoningEffort: optional(identifier), media: optional(array(text(64, true, /^[a-f0-9]{64}$/), TASK_IMAGE_LIMITS.count)), attachments: optional(parseTaskAttachments), targets: optional(array(id, 64)) }),
  'tasks:queue:remove': object({ taskId: id, id }),
  'tasks:queue:edit': object({ taskId: id, id, message: text(100_000) }),
  'tasks:queue:steer': object({ taskId: id, id }),
  'tasks:compact': id,
  'tasks:cancel': id,
  'tasks:delete': id,
  'tasks:settle': id,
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
