import { sql, type SQL } from 'drizzle-orm'
import { DEFAULT_WORKSPACE_ID, MAX_WORKSPACE_NAME_LENGTH } from '@anvil/protocol/types'
import type { ComposerPreferences, TaskCheckoutMode, TaskKind } from '@anvil/protocol/types'

type TaskReviewPolicy = 'review_each_issue' | 'review_at_task_end'
import type { Issue } from '@anvil/protocol/anvil-issue-tracker'
import { BOARD_CARD_PRIORITIES, BOARD_CARD_STATUSES } from '@anvil/protocol/board'
import type { BoardCardPriority, BoardCardStatus } from '@anvil/protocol/board'
import { type AnySQLiteColumn, check, foreignKey, index, integer, primaryKey, real, sqliteTable, text, uniqueIndex } from 'drizzle-orm/sqlite-core'
import type { SQLiteColumn } from 'drizzle-orm/sqlite-core'
import type {
  DeliveryStatus,
  TaskComment,
  TaskEventCategory,
  TaskEventKind,
  TaskStatus,
  StreamName,
  TaskExecutionState
} from '@anvil/protocol/types'
import type { TaskResultNoticeKind } from '@anvil/protocol/types'
import { AGENT_RUN_OUTCOMES, AGENT_RUN_STATUSES } from '@anvil/protocol/agent-runs'
import type { AgentRunOutcome, AgentRunStatus } from '@anvil/protocol/agent-runs'
import { CREW_ITEM_KINDS, CREW_PATTERNS, CREW_RESULT_KINDS, CREW_ROLES, CREW_STATUSES, CREW_WORKER_STATUSES } from '@anvil/protocol/crews'
import type { CrewAssignment, CrewItemKind, CrewPattern, CrewResultKind, CrewRole, CrewRoute, CrewStatus, CrewTurn, CrewWorkerStatus, CrewWorkflow } from '@anvil/protocol/crews'

/**
 * Renders a TypeScript union as a SQL `IN (...)` list for a CHECK constraint.
 * The values are inlined with `sql.raw` rather than interpolated: interpolation
 * produces bound parameters, and a constraint cannot carry `?` placeholders.
 */
function oneOf(column: SQLiteColumn, values: readonly string[]): SQL {
  const literals = values.map((value) => `'${value.replaceAll("'", "''")}'`).join(', ')
  return sql`${column} IN (${sql.raw(literals)})`
}

const TASK_STATUSES: TaskStatus[] = ['pending', 'running', 'succeeded', 'failed', 'cancelled']
const TASK_REVIEW_POLICIES: TaskReviewPolicy[] = ['review_each_issue', 'review_at_task_end']
const TASK_CHECKOUT_MODES: TaskCheckoutMode[] = ['worktree', 'local']
const DELIVERY_STATUSES: DeliveryStatus[] = [
  'preparing',
  'working',
  'finalizing',
  'did_not_commit',
  'reviewable',
  'merge_conflict',
  'approved',
  'no_changes',
  'agent_failed',
  'failed',
  'unavailable'
]
const STREAMS: StreamName[] = ['stdout', 'stderr', 'system']
const EVENT_KINDS: TaskEventKind[] = ['output', 'did_not_commit', 'delivery']
const EVENT_CATEGORIES: TaskEventCategory[] = [
  'message',
  'thinking',
  'tool_use',
  'tool_result',
  'system',
  'error'
]
const COMMENT_SIDES: TaskComment['side'][] = ['additions', 'deletions']
const TASK_RESULT_NOTICE_KINDS: TaskResultNoticeKind[] = ['reviewable', 'no_changes', 'completed']

export const workspaces = sqliteTable('workspaces', {
  id: text('id').primaryKey(),
  name: text('name').notNull(),
  nameKey: text('name_key').notNull(),
  createdAt: integer('created_at').notNull()
}, (table) => [
  uniqueIndex('workspaces_name_key_unique').on(table.nameKey),
  check('workspaces_name_length', sql`length(${table.name}) BETWEEN 1 AND ${sql.raw(String(MAX_WORKSPACE_NAME_LENGTH))}`)
])

// Global application state contains only the selected profile, never its preferences.
export const appState = sqliteTable('app_state', {
  key: text('key').primaryKey(),
  value: text('value').notNull()
})

export const projects = sqliteTable(
  'projects',
  {
    id: text('id').primaryKey(),
    name: text('name').notNull(),
    path: text('path').notNull().unique(),
    createdAt: integer('created_at').notNull(),
    monthlyTokenLimit: integer('monthly_token_limit'),
    monthlyCostLimitUsd: real('monthly_cost_limit_usd'),
    // SQLite has no boolean; `mode: 'boolean'` maps 0/1 to a JS boolean, which
    // also stops booleans reaching the driver, which cannot bind them.
    finishOnPush: integer('finish_on_push', { mode: 'boolean' }).notNull().default(false),
    shipPushes: integer('ship_pushes', { mode: 'boolean' }).notNull().default(false),
    checkCommand: text('check_command'),
    setupCommand: text('setup_command'),
    worktreeProfile: text('worktree_profile', { mode: 'json' }).$type<import('@anvil/protocol/types').WorktreeProfile>(),
    autoSetup: integer('auto_setup', { mode: 'boolean' }).notNull().default(true),
    autoShip: integer('auto_ship', { mode: 'boolean' }).notNull().default(false),
    shipBranch: text('ship_branch'),
    gitPlatform: text('git_platform').$type<'github'>().notNull().default('github')
  },
  (table) => [
    check('projects_finish_on_push_bool', sql`${table.finishOnPush} IN (0, 1)`),
    check('projects_ship_pushes_bool', sql`${table.shipPushes} IN (0, 1)`),
    check('projects_auto_ship_bool', sql`${table.autoShip} IN (0, 1)`),
    check('projects_git_platform_valid', oneOf(table.gitPlatform, ['github']))
  ]
)

export const tasks = sqliteTable(
  'tasks',
  {
    id: text('id').primaryKey(),
    reviewPolicy: text('review_policy').$type<TaskReviewPolicy>().notNull().default('review_each_issue'),
    checkoutMode: text('checkout_mode').$type<TaskCheckoutMode>().notNull().default('worktree'),
    kind: text('kind').$type<TaskKind>().notNull().default('task'),
    parentTaskId: text('parent_task_id'),
    startBase: text('start_base'),
    workspaceId: text('workspace_id').notNull().default(DEFAULT_WORKSPACE_ID)
      .references(() => workspaces.id, { onDelete: 'restrict' }),
    projectId: text('project_id')
      .references(() => projects.id, { onDelete: 'cascade' }),
    designId: text('design_id').references((): AnySQLiteColumn => designs.id, { onDelete: 'cascade' }),
    crewPattern: text('crew_pattern').$type<CrewPattern>(),
    agentId: text('agent_id').notNull(),
    agentLabel: text('agent_label').notNull(),
    model: text('model'),
    prompt: text('prompt').notNull(),
    title: text('title').notNull(),
    titlePending: integer('title_pending', { mode: 'boolean' }),
    cwd: text('cwd').notNull(),
    status: text('status').$type<TaskStatus>().notNull(),
    startedAt: integer('started_at').notNull(),
    endedAt: integer('ended_at'),
    workingTimeMs: integer('working_time_ms').notNull().default(0),
    workingStartedAt: integer('working_started_at'),
    reviewedAt: integer('reviewed_at'),
    reviewState: text('review_state', { mode: 'json' }).$type<NonNullable<import('@anvil/protocol/types').Task['reviewState']>>(),
    triage: text('triage', { mode: 'json' }).$type<NonNullable<import('@anvil/protocol/types').Task['triage']>>(),
    settledAt: integer('settled_at'),
    unarchivedAt: integer('unarchived_at'),
    interactedAt: integer('interacted_at'),
    exitCode: integer('exit_code'),
    error: text('error'),
    inputTokens: integer('input_tokens').notNull().default(0),
    outputTokens: integer('output_tokens').notNull().default(0),
    cachedTokens: integer('cached_tokens').notNull().default(0),
    totalTokens: integer('total_tokens').notNull().default(0),
    costUsd: real('cost_usd'),
    deliveryStatus: text('delivery_status')
      .$type<DeliveryStatus>()
      .notNull()
      .default('unavailable'),
    mergeConflict: text('merge_conflict', { mode: 'json' }).$type<import('@anvil/protocol/types').TaskMergeConflict>(),
    expectedFiles: text('expected_files', { mode: 'json' }).$type<string[]>(),
    reviewPaths: text('review_paths', { mode: 'json' }).$type<string[]>(),
    baseBranch: text('base_branch'),
    branchName: text('branch_name'),
    baseCommit: text('base_commit'),
    headCommit: text('head_commit'),
    pushedCommit: text('pushed_commit'),
    shippedCommit: text('shipped_commit'),
    shippedHead: text('shipped_head'),
    shippedBranch: text('shipped_branch'),
    checks: text('checks', { mode: 'json' }).$type<import('@anvil/protocol/types').TaskChecks>(),
    promptQueue: text('prompt_queue', { mode: 'json' }).$type<import('@anvil/protocol/types').TaskQueuedPrompt[]>(),
    filesChanged: integer('files_changed').notNull().default(0),
    additions: integer('additions').notNull().default(0),
    deletions: integer('deletions').notNull().default(0),
    deliveryError: text('delivery_error'),
    contextUsed: integer('context_used'),
    contextSize: integer('context_size'),
    contextCompactionError: text('context_compaction_error'),
    sessionId: text('session_id'),
    origin: text('conversation_origin', { mode: 'json' }).$type<import('@anvil/protocol/types').ConversationOrigin>(),
    sessionNotes: text('session_notes'),
    sessionQuestions: text('session_questions', { mode: 'json' }).$type<import('@anvil/protocol/task-sessions').SessionQuestion[]>(),
    sessionTurns: integer('session_turns').notNull().default(0)
  },
  (table) => [
    // Plain columns, not `sql`…DESC`` — drizzle-kit re-emits a raw index
    // expression as a quoted identifier when it rebuilds the table, producing a
    // migration that cannot run. SQLite reads an index in either direction, so
    // this still serves `ORDER BY started_at DESC`.
    index('tasks_workspace_started_idx').on(table.workspaceId, table.startedAt),
    index('tasks_project_started_idx').on(table.projectId, table.startedAt),
    uniqueIndex('tasks_workspace_ownership_unique').on(table.workspaceId, table.id),
    uniqueIndex('tasks_ownership_unique').on(table.workspaceId, table.projectId, table.id),
    check('tasks_review_policy_valid', oneOf(table.reviewPolicy, TASK_REVIEW_POLICIES)),
    check('tasks_checkout_mode_valid', oneOf(table.checkoutMode, TASK_CHECKOUT_MODES)),
    check('tasks_status_valid', oneOf(table.status, TASK_STATUSES)),
    check('tasks_delivery_status_valid', oneOf(table.deliveryStatus, DELIVERY_STATUSES))
  ]
)

export const taskResultNotices = sqliteTable(
  'task_result_notices',
  {
    id: text('id').primaryKey(),
    workspaceId: text('workspace_id').notNull()
      .references(() => workspaces.id, { onDelete: 'cascade' }),
    projectId: text('project_id')
      .references(() => projects.id, { onDelete: 'cascade' }),
    taskId: text('task_id').notNull(),
    resultVersion: integer('result_version').notNull(),
    kind: text('kind').$type<TaskResultNoticeKind>().notNull(),
    headCommit: text('head_commit'),
    createdAt: integer('created_at').notNull(),
    seenAt: integer('seen_at'),
    dismissedAt: integer('dismissed_at')
  },
  (table) => [
    foreignKey({
      columns: [table.workspaceId, table.taskId],
      foreignColumns: [tasks.workspaceId, tasks.id],
      name: 'task_result_notices_workspace_task_fk'
    }).onDelete('cascade'),
    foreignKey({
      columns: [table.workspaceId, table.projectId, table.taskId],
      foreignColumns: [tasks.workspaceId, tasks.projectId, tasks.id],
      name: 'task_result_notices_task_ownership_fk'
    }).onDelete('cascade'),
    uniqueIndex('task_result_notices_task_version_unique').on(table.taskId, table.resultVersion),
    index('task_result_notices_workspace_created_idx').on(table.workspaceId, table.createdAt),
    index('task_result_notices_project_created_idx').on(table.projectId, table.createdAt),
    check('task_result_notices_version_positive', sql`${table.resultVersion} > 0`),
    check('task_result_notices_kind_valid', oneOf(table.kind, TASK_RESULT_NOTICE_KINDS))
  ]
)

export const designs = sqliteTable('designs', {
  id: text('id').primaryKey(),
  workspaceId: text('workspace_id').notNull().references(() => workspaces.id, { onDelete: 'restrict' }),
  projectId: text('project_id').references(() => projects.id, { onDelete: 'set null' }),
  name: text('name').notNull(),
  createdAt: integer('created_at').notNull()
}, (table) => [index('designs_workspace_idx').on(table.workspaceId)])

export const taskReports = sqliteTable('task_reports', {
  taskId: text('task_id').primaryKey()
    .references(() => tasks.id, { onDelete: 'cascade' }),
  afterSequence: integer('after_sequence').notNull().default(0),
  summary: text('summary'),
  reportedAt: integer('reported_at')
})

export const taskTurnUsage = sqliteTable(
  'task_turn_usage',
  {
    id: text('id').primaryKey(),
    taskId: text('task_id')
      .notNull()
      .references(() => tasks.id, { onDelete: 'cascade' }),
    workerId: text('worker_id'),
    stage: text('stage'),
    agentId: text('agent_id').notNull(),
    model: text('model'),
    startedAt: integer('started_at').notNull(),
    updatedAt: integer('updated_at').notNull(),
    inputTokens: integer('input_tokens').notNull().default(0),
    outputTokens: integer('output_tokens').notNull().default(0),
    cachedTokens: integer('cached_tokens').notNull().default(0),
    totalTokens: integer('total_tokens').notNull().default(0),
    costUsd: real('cost_usd')
  },
  (table) => [
    index('task_turn_usage_task_idx').on(table.taskId, table.startedAt),
    index('task_turn_usage_started_idx').on(table.startedAt)
  ]
)

export const taskComments = sqliteTable(
  'task_comments',
  {
    id: text('id').primaryKey(),
    taskId: text('task_id')
      .notNull()
      .references(() => tasks.id, { onDelete: 'cascade' }),
    file: text('file').notNull(),
    side: text('side').$type<TaskComment['side']>().notNull(),
    lineNumber: integer('line_number').notNull(),
    body: text('body').notNull(),
    createdAt: integer('created_at').notNull(),
    sentAt: integer('sent_at')
  },
  (table) => [
    index('task_comments_task_idx').on(table.taskId, table.createdAt),
    check('task_comments_side_valid', oneOf(table.side, COMMENT_SIDES))
  ]
)

export const taskCheckpoints = sqliteTable('task_checkpoints', {
  id: text('id').primaryKey(),
  taskId: text('task_id').notNull().references(() => tasks.id, { onDelete: 'cascade' }),
  label: text('label').notNull(),
  createdAt: integer('created_at').notNull(),
  commit: text('snapshot_commit'),
  sequence: integer('event_sequence').notNull(),
  excluded: text('excluded', { mode: 'json' }).$type<[number, number][]>().notNull(),
  notes: text('notes')
}, (table) => [index('task_checkpoints_task_idx').on(table.taskId, table.createdAt)])

export const taskEvents = sqliteTable(
  'task_events',
  {
    // Insertion order is how the log is read back, so the ordering key is the
    // primary key rather than the event's own id.
    sequence: integer('sequence').primaryKey({ autoIncrement: true }),
    hidden: integer('hidden', { mode: 'boolean' }).notNull().default(false),
    id: text('id').notNull().unique(),
    taskId: text('task_id')
      .notNull()
      .references(() => tasks.id, { onDelete: 'cascade' }),
    issueId: text('issue_id'),
    workerId: text('worker_id'),
    ts: integer('ts').notNull(),
    stream: text('stream').$type<StreamName>().notNull(),
    kind: text('kind').$type<TaskEventKind>().notNull().default('output'),
    category: text('category').$type<TaskEventCategory>().notNull().default('message'),
    text: text('text').notNull(),
    title: text('title'),
    edits: text('edits', { mode: 'json' }).$type<import('@anvil/protocol/task-event-edits').TaskEventEdit[]>(),
    media: text('media', { mode: 'json' }).$type<import('@anvil/protocol/types').TaskEventMedia[]>()
  },
  (table) => [
    index('task_events_task_sequence_idx').on(table.taskId, table.sequence),
    check('task_events_stream_valid', oneOf(table.stream, STREAMS)),
    check('task_events_kind_valid', oneOf(table.kind, EVENT_KINDS)),
    check('task_events_category_valid', oneOf(table.category, EVENT_CATEGORIES))
  ]
)

// Retained only as the source for the one-time Default workspace bootstrap.
export const settings = sqliteTable('settings', {
  key: text('key').primaryKey(),
  value: text('value').notNull()
})

export const workspaceSettings = sqliteTable('workspace_settings', {
  workspaceId: text('workspace_id').notNull()
    .references(() => workspaces.id, { onDelete: 'restrict' }),
  key: text('key').notNull(),
  value: text('value').notNull()
}, (table) => [primaryKey({ columns: [table.workspaceId, table.key] })])

export const workspacePreferences = sqliteTable('workspace_preferences', {
  workspaceId: text('workspace_id').primaryKey().references(() => workspaces.id, { onDelete: 'restrict' }),
  composer: text('composer', { mode: 'json' }).$type<ComposerPreferences>().notNull(),
  lastProjectId: text('last_project_id').references(() => projects.id, { onDelete: 'set null' })
}, (table) => [index('workspace_preferences_project_idx').on(table.lastProjectId)])

export const taskConversations = sqliteTable('task_conversations', {
  taskId: text('task_id').primaryKey().references(() => tasks.id, { onDelete: 'cascade' }),
  routing: text('routing', { mode: 'json' }).$type<import('@anvil/protocol/factories').SessionRouting>(),
  handoff: text('handoff', { mode: 'json' }).$type<import('@anvil/protocol/types').TaskHandoff>()
})

export const taskExecutions = sqliteTable('task_executions', {
  taskId: text('task_id').primaryKey().references(() => tasks.id, { onDelete: 'cascade' }),
  state: text('state', { mode: 'json' }).$type<TaskExecutionState>().notNull()
})

export const taskPullRequests = sqliteTable('task_pull_requests', {
  taskId: text('task_id').primaryKey().references(() => tasks.id, { onDelete: 'cascade' }),
  repository: text('repository').notNull(),
  number: integer('number').notNull(),
  headSha: text('head_sha').notNull(),
  sourceBranch: text('source_branch').notNull(),
  targetBranch: text('target_branch').notNull()
})

// Anvil issue tracker ownership is parent -> task -> project. Do not duplicate project_id.
// Sequence keys replace implicit rowid ordering and are never reused.
export const parentIssues = sqliteTable('parent_issues', {
  sequence: integer('sequence').primaryKey({ autoIncrement: true }),
  id: text('id').notNull().unique(),
  anvilTaskId: text('anvil_task_id').notNull().unique()
    .references(() => tasks.id, { onDelete: 'cascade' }),
  title: text('title').notNull(),
  description: text('description').notNull()
})

export const issues = sqliteTable('issues', {
  sequence: integer('sequence').primaryKey({ autoIncrement: true }),
  id: text('id').notNull().unique(),
  parentId: text('parent_id').notNull().references(() => parentIssues.id, { onDelete: 'cascade' }),
  title: text('title').notNull(),
  description: text('description').notNull(),
  expectedFiles: text('expected_files', { mode: 'json' }).$type<string[]>(),
  checklist: text('checklist', { mode: 'json' }).$type<string[]>().notNull(),
  validation: text('validation').notNull(),
  labels: text('labels', { mode: 'json' }).$type<string[]>().notNull(),
  priority: text('priority').$type<Issue['priority']>().notNull(),
  status: text('status').$type<Issue['status']>().notNull(),
  startedAt: integer('started_at'),
  completedAt: integer('completed_at'),
  // Task worktree commit range captured for the per-issue diff.
  baseCommit: text('base_commit'),
  headCommit: text('head_commit')
}, (table) => [
  index('issues_parent_sequence_idx').on(table.parentId, table.sequence),
  check('issues_priority_valid', oneOf(table.priority, ['urgent', 'high', 'medium', 'low'])),
  check('issues_status_valid', oneOf(table.status, ['queued', 'working', 'blocked', 'complete']))
])

// The Issue.dependencies array is read from these rows ORDER BY position.
// Cross-parent dependencies remain supported. Deleting either endpoint removes
// the link, including when a task/project deletion cascades through its issues.
// Runtime graph validation must still reject cycles before writing a batch.
export const issueDependencies = sqliteTable('issue_dependencies', {
  issueId: text('issue_id').notNull().references(() => issues.id, { onDelete: 'cascade' }),
  dependencyId: text('dependency_id').notNull().references(() => issues.id, { onDelete: 'cascade' }),
  position: integer('position').notNull()
}, (table) => [
  primaryKey({ columns: [table.issueId, table.dependencyId] }),
  uniqueIndex('issue_dependencies_position_idx').on(table.issueId, table.position),
  index('issue_dependencies_target_idx').on(table.dependencyId),
  check('issue_dependencies_position_valid', sql`${table.position} >= 0`),
  check('issue_dependencies_not_self', sql`${table.issueId} <> ${table.dependencyId}`)
])

export const boardCards = sqliteTable('board_cards', {
  id: text('id').primaryKey(),
  workspaceId: text('workspace_id').notNull().references(() => workspaces.id, { onDelete: 'cascade' }),
  projectId: text('project_id').references(() => projects.id, { onDelete: 'cascade' }),
  title: text('title').notNull(),
  description: text('description').notNull(),
  status: text('status').$type<BoardCardStatus>().notNull(),
  priority: text('priority').$type<BoardCardPriority>().notNull(),
  createdAt: integer('created_at').notNull()
}, (table) => [
  index('board_cards_workspace_created_idx').on(table.workspaceId, table.createdAt),
  check('board_cards_status_valid', oneOf(table.status, BOARD_CARD_STATUSES)),
  check('board_cards_priority_valid', oneOf(table.priority, BOARD_CARD_PRIORITIES))
])

export const crews = sqliteTable('crews', {
  taskId: text('task_id').primaryKey().references(() => tasks.id, { onDelete: 'cascade' }),
  pattern: text('pattern').$type<CrewPattern>().notNull(),
  workflow: text('workflow', { mode: 'json' }).$type<CrewWorkflow>().notNull(),
  stage: text('stage').notNull(),
  round: integer('round').notNull().default(0),
  status: text('status').$type<CrewStatus>().notNull(),
  userRequest: text('user_request').notNull(),
  notes: text('notes'),
  notesUpdatedAt: integer('notes_updated_at'),
  routerTurns: integer('router_turns').notNull().default(0),
  createdAt: integer('created_at').notNull(),
  updatedAt: integer('updated_at').notNull()
}, (table) => [
  check('crews_pattern_valid', oneOf(table.pattern, CREW_PATTERNS)),
  check('crews_status_valid', oneOf(table.status, CREW_STATUSES))
])

export const crewWorkers = sqliteTable('crew_workers', {
  id: text('id').primaryKey(),
  taskId: text('task_id').notNull().references(() => crews.taskId, { onDelete: 'cascade' }),
  role: text('role').$type<CrewRole>().notNull(),
  label: text('label').notNull(),
  agentId: text('agent_id').notNull(),
  model: text('model'),
  reasoningEffort: text('reasoning_effort'),
  lens: text('lens'),
  status: text('status').$type<CrewWorkerStatus>().notNull(),
  assignment: text('assignment', { mode: 'json' }).$type<CrewAssignment>().notNull(),
  sessionId: text('session_id'),
  cwd: text('cwd'),
  error: text('error'),
  inputTokens: integer('input_tokens').notNull().default(0),
  outputTokens: integer('output_tokens').notNull().default(0),
  cachedTokens: integer('cached_tokens').notNull().default(0),
  totalTokens: integer('total_tokens').notNull().default(0),
  costUsd: real('cost_usd'),
  contextUsed: integer('context_used'),
  contextSize: integer('context_size'),
  createdAt: integer('created_at').notNull(),
  startedAt: integer('started_at'),
  endedAt: integer('ended_at'),
  turns: text('turns', { mode: 'json' }).$type<CrewTurn[]>()
}, (table) => [
  index('crew_workers_task_idx').on(table.taskId, table.createdAt),
  check('crew_workers_role_valid', oneOf(table.role, CREW_ROLES)),
  check('crew_workers_status_valid', oneOf(table.status, CREW_WORKER_STATUSES))
])

export const crewMessages = sqliteTable('crew_messages', {
  id: text('id').primaryKey(),
  taskId: text('task_id').notNull().references(() => crews.taskId, { onDelete: 'cascade' }),
  text: text('text').notNull(),
  targets: text('targets', { mode: 'json' }).$type<string[]>().notNull(),
  route: text('route', { mode: 'json' }).$type<CrewRoute>(),
  createdAt: integer('created_at').notNull()
}, (table) => [index('crew_messages_task_idx').on(table.taskId, table.createdAt)])

export const crewItems = sqliteTable('crew_items', {
  id: text('id').primaryKey(),
  taskId: text('task_id').notNull().references(() => crews.taskId, { onDelete: 'cascade' }),
  workerId: text('worker_id').references(() => crewWorkers.id, { onDelete: 'set null' }),
  kind: text('kind').$type<CrewItemKind>().notNull(),
  title: text('title').notNull(),
  body: text('body'),
  reply: text('reply'),
  options: text('options', { mode: 'json' }).$type<string[]>(),
  groupId: text('group_id'),
  custom: integer('custom', { mode: 'boolean' }),
  createdAt: integer('created_at').notNull(),
  resolvedAt: integer('resolved_at')
}, (table) => [
  index('crew_items_task_idx').on(table.taskId, table.createdAt),
  check('crew_items_kind_valid', oneOf(table.kind, CREW_ITEM_KINDS))
])

export const crewResults = sqliteTable('crew_results', {
  id: text('id').primaryKey(),
  taskId: text('task_id').notNull().references(() => crews.taskId, { onDelete: 'cascade' }),
  workerId: text('worker_id').references(() => crewWorkers.id, { onDelete: 'set null' }),
  round: integer('round').notNull(),
  kind: text('kind').$type<CrewResultKind>().notNull(),
  payload: text('payload', { mode: 'json' }).$type<unknown>().notNull(),
  createdAt: integer('created_at').notNull()
}, (table) => [
  index('crew_results_task_idx').on(table.taskId, table.createdAt),
  check('crew_results_kind_valid', oneOf(table.kind, CREW_RESULT_KINDS))
])

export const agentRuns = sqliteTable('agent_runs', {
  id: text('id').primaryKey(),
  taskId: text('task_id').notNull().references(() => tasks.id, { onDelete: 'cascade' }),
  workerId: text('worker_id'),
  issueId: text('issue_id'),
  agentId: text('agent_id').notNull(),
  status: text('status').$type<AgentRunStatus>().notNull(),
  outcome: text('outcome').$type<AgentRunOutcome>(),
  sessionId: text('session_id'),
  resumedSessionId: text('resumed_session_id'),
  accepted: integer('accepted', { mode: 'boolean' }).notNull().default(false),
  attempt: integer('attempt').notNull().default(0),
  restarts: integer('restarts').notNull().default(0),
  retryAt: integer('retry_at'),
  error: text('error'),
  startedAt: integer('started_at').notNull(),
  updatedAt: integer('updated_at').notNull(),
  endedAt: integer('ended_at')
}, (table) => [
  index('agent_runs_task_idx').on(table.taskId, table.workerId, table.startedAt),
  index('agent_runs_status_idx').on(table.status),
  check('agent_runs_status_valid', oneOf(table.status, AGENT_RUN_STATUSES)),
  check('agent_runs_outcome_valid', oneOf(table.outcome, AGENT_RUN_OUTCOMES))
])
