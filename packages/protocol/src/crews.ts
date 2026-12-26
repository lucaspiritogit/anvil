export const CREW_PATTERNS = ['single', 'builder-verifier', 'lanes', 'best-of-n', 'council', 'super-team'] as const
export type CrewPattern = typeof CREW_PATTERNS[number]

export const AVAILABLE_CREW_PATTERNS: readonly CrewPattern[] = CREW_PATTERNS

/** "auto" lets the triage skill pick the pattern before any worker starts. */
export type CrewPatternChoice = CrewPattern | 'auto'
export const CREW_COMPLEXITIES = ['simple', 'medium', 'split', 'difficult'] as const
export type CrewComplexity = typeof CREW_COMPLEXITIES[number]

export const REVIEW_LENSES = ['security', 'edge-cases', 'simplicity', 'ux', 'tests', 'performance'] as const
export type ReviewLens = typeof REVIEW_LENSES[number]
export const REVIEW_LENS_LABEL: Record<ReviewLens, string> = {
  security: 'Security', 'edge-cases': 'Edge cases', simplicity: 'Simplicity', ux: 'UX', tests: 'Tests', performance: 'Performance'
}
export const DEFAULT_REVIEW_LENSES: ReviewLens[] = ['security', 'edge-cases']

export const CREW_ROLES = ['orchestrator', 'builder', 'verifier', 'reviewer', 'lane', 'candidate', 'seat', 'juror'] as const
export type CrewRole = typeof CREW_ROLES[number]

export const CREW_STATUSES = ['running', 'waiting', 'complete', 'blocked', 'cancelled', 'failed'] as const
export type CrewStatus = typeof CREW_STATUSES[number]

export const CREW_WORKER_STATUSES = ['queued', 'running', 'succeeded', 'failed', 'cancelled', 'blocked'] as const
export type CrewWorkerStatus = typeof CREW_WORKER_STATUSES[number]

export const CREW_ITEM_KINDS = ['done', 'in_progress', 'answer', 'question'] as const
export type CrewItemKind = typeof CREW_ITEM_KINDS[number]

export const CREW_RESULT_KINDS = ['triage', 'verdict', 'finding', 'proposal', 'vote', 'score', 'lane_plan'] as const
export type CrewResultKind = typeof CREW_RESULT_KINDS[number]

export const DEFAULT_CREW_MAX_ROUNDS = 1
export const DEFAULT_CREW_MAX_PARALLEL_SESSIONS = 4
export const MAX_CREW_SUMMARY_LENGTH = 600
export const MAX_CREW_NOTES_LENGTH = 4000

/** One agent seat in a workflow: which agent and model fill a role. */
export interface CrewSeat {
  agentId: string
  model?: string
  reasoningEffort?: string
  lens?: string
}

export interface CrewWorkflow {
  roles: Partial<Record<CrewRole, CrewSeat[]>>
  maxRounds: number
  budgetUsd?: number
  maxParallelSessions?: number
  /** The pattern is chosen by triage once the crew starts. */
  auto?: boolean
  /** Wait for the user to accept triage's choice before any worker starts. */
  confirmTriage?: boolean
  /** Send blocking reviewer findings back to the builder once. */
  reviewFix?: boolean
  /** Extra scoring command for best of N, run after the project's check command. */
  evalCommand?: string
}

export interface CrewStartInput {
  pattern: CrewPatternChoice
  workflow: CrewWorkflow
}

/** What the orchestrator adds for a worker. Quotes are exact substrings of the user's words. */
export interface CrewAssignment {
  quotes: string[]
  summary?: string
  scope?: string[]
  /** The crew round the worker was started in. */
  round?: number
  /** Set on the orchestrator that receives every user message and chooses who handles it. */
  duty?: 'route'
}

export interface Crew {
  taskId: string
  pattern: CrewPattern
  workflow: CrewWorkflow
  stage: string
  round: number
  status: CrewStatus
  /** The user's original request, stored once and never rewritten. */
  userRequest: string
  /** The routing orchestrator's own notes, rewritten whole each time; never the user's words. */
  notes?: string
  notesUpdatedAt?: number
  createdAt: number
  updatedAt: number
}

/** One uninterrupted stretch of a worker's session; a resumed worker has several. */
export interface CrewTurn {
  startedAt: number
  endedAt?: number
}

export interface CrewWorker {
  id: string
  taskId: string
  role: CrewRole
  label: string
  agentId: string
  model?: string
  reasoningEffort?: string
  lens?: string
  status: CrewWorkerStatus
  assignment: CrewAssignment
  sessionId?: string
  cwd?: string
  error?: string
  inputTokens: number
  outputTokens: number
  cachedTokens: number
  totalTokens: number
  costUsd: number | null
  contextUsed?: number | null
  contextSize?: number | null
  createdAt: number
  startedAt?: number
  endedAt?: number
  turns?: CrewTurn[]
}

/** A user message kept verbatim, with the workers it was routed to. */
export const CREW_ROUTE_ACTIONS = ['deliver', 'start', 'answer', 'default'] as const
export type CrewRouteAction = typeof CREW_ROUTE_ACTIONS[number]

/** Where the orchestrator sent a user message. Anvil delivers the words itself; the orchestrator only chooses. */
export interface CrewRoute {
  /** deliver: to existing agents. start: a new builder. answer: the orchestrator replied itself. default: Anvil's fixed rule, when the orchestrator did not decide. */
  action: CrewRouteAction
  workerIds: string[]
  reason: string
  reply?: string
}

export interface CrewMessage {
  id: string
  taskId: string
  text: string
  /** Worker ids, or empty for every worker. */
  targets: string[]
  /** Missing while the orchestrator is still deciding, and on messages the user addressed themselves. */
  route?: CrewRoute
  createdAt: number
}

export interface CrewItem {
  id: string
  taskId: string
  workerId?: string
  kind: CrewItemKind
  title: string
  body?: string
  reply?: string
  options?: string[]
  groupId?: string
  custom?: boolean
  createdAt: number
  resolvedAt?: number
}

export interface CrewResult {
  id: string
  taskId: string
  workerId?: string
  round: number
  kind: CrewResultKind
  payload: unknown
  createdAt: number
}

export interface CrewSnapshot {
  crew: Crew
  workers: CrewWorker[]
  messages: CrewMessage[]
  items: CrewItem[]
  results: CrewResult[]
  issues?: CrewIssue[]
}

export interface CrewMessageInput {
  taskId: string
  text: string
  targets?: string[]
}

export const MAX_CREW_QUESTIONS = 5
export const MIN_CREW_QUESTION_OPTIONS = 2
export const MAX_CREW_QUESTION_OPTIONS = 4

export interface CrewQuestionAnswer {
  itemId: string
  option?: number
  reply?: string
}

export type CrewAnswerInput =
  | { taskId: string; itemId: string; reply: string }
  | { taskId: string; answers: CrewQuestionAnswer[] }

export function isCrewPattern(value: unknown): value is CrewPattern {
  return typeof value === 'string' && (CREW_PATTERNS as readonly string[]).includes(value)
}

export function isCrewRole(value: unknown): value is CrewRole {
  return typeof value === 'string' && (CREW_ROLES as readonly string[]).includes(value)
}

export function crewTotals(workers: Pick<CrewWorker, 'inputTokens' | 'outputTokens' | 'cachedTokens' | 'totalTokens' | 'costUsd'>[]) {
  return workers.reduce((total, worker) => ({
    inputTokens: total.inputTokens + worker.inputTokens,
    outputTokens: total.outputTokens + worker.outputTokens,
    cachedTokens: total.cachedTokens + worker.cachedTokens,
    totalTokens: total.totalTokens + worker.totalTokens,
    costUsd: worker.costUsd === null ? total.costUsd : (total.costUsd ?? 0) + worker.costUsd
  }), { inputTokens: 0, outputTokens: 0, cachedTokens: 0, totalTokens: 0, costUsd: null as number | null })
}

export const CREW_FINDING_SEVERITIES = ['high', 'medium', 'low'] as const
export type CrewFindingSeverity = typeof CREW_FINDING_SEVERITIES[number]

export type CrewFindingState = 'sent' | 'dismissed'

export interface CrewFinding {
  severity: CrewFindingSeverity
  body: string
  file?: string
  line?: number
  /** Set once the finding went to the builder or the user dismissed it. */
  state?: CrewFindingState
}

/** A verifier's structured verdict, stored as a crew result of kind "verdict". */
export interface CrewVerdict {
  verdict: 'pass' | 'fail'
  summary: string
  findings: CrewFinding[]
}

export const CREW_PATTERN_LABEL: Record<CrewPattern, string> = {
  single: 'Single',
  'builder-verifier': 'Builder + verifier',
  lanes: 'Split into lanes',
  'best-of-n': 'Best of N',
  council: 'Council of models',
  'super-team': 'Super team'
}

export const CREW_ROLE_LABEL: Record<CrewRole, string> = {
  orchestrator: 'Orchestrator',
  builder: 'Builder',
  verifier: 'Verifier',
  reviewer: 'Reviewer',
  lane: 'Lane builder',
  candidate: 'Candidate',
  seat: 'Council seat',
  juror: 'Juror'
}

/** The roles each pattern needs seats for, with how many seats it accepts. */
export const CREW_PATTERN_ROLES: Record<CrewPattern, { role: CrewRole; min: number; max: number }[]> = {
  single: [{ role: 'builder', min: 1, max: 1 }, { role: 'reviewer', min: 0, max: 6 }],
  'builder-verifier': [{ role: 'builder', min: 1, max: 1 }, { role: 'verifier', min: 1, max: 3 }, { role: 'reviewer', min: 0, max: 6 }],
  lanes: [{ role: 'orchestrator', min: 1, max: 1 }, { role: 'lane', min: 1, max: 6 }, { role: 'reviewer', min: 0, max: 6 }],
  'best-of-n': [{ role: 'candidate', min: 2, max: 6 }, { role: 'reviewer', min: 0, max: 6 }],
  council: [{ role: 'orchestrator', min: 1, max: 1 }, { role: 'seat', min: 2, max: 5 }, { role: 'juror', min: 1, max: 5 }, { role: 'builder', min: 1, max: 1 }, { role: 'reviewer', min: 0, max: 6 }],
  'super-team': [{ role: 'orchestrator', min: 1, max: 1 }, { role: 'seat', min: 2, max: 5 }, { role: 'juror', min: 1, max: 5 }, { role: 'builder', min: 1, max: 1 }, { role: 'verifier', min: 1, max: 3 }, { role: 'reviewer', min: 1, max: 6 }]
}

export interface CrewPreset {
  name: string
  pattern: CrewPattern
  workflow: CrewWorkflow
}

/** Workspace defaults for new crews, edited in Settings → Crews. */
export interface CrewDefaults {
  workflow: CrewWorkflow
  presets: CrewPreset[]
  defaultWorkflow?: string
}

export const DEFAULT_CREW_DEFAULTS: CrewDefaults = {
  workflow: { roles: {}, maxRounds: DEFAULT_CREW_MAX_ROUNDS, maxParallelSessions: DEFAULT_CREW_MAX_PARALLEL_SESSIONS },
  presets: []
}

function normalizeSeat(value: unknown): CrewSeat | null {
  if (!value || typeof value !== 'object') return null
  const seat = value as Record<string, unknown>
  if (typeof seat.agentId !== 'string' || !seat.agentId) return null
  const lens = typeof seat.lens === 'string' && seat.lens ? { lens: seat.lens } : {}
  if (seat.agentId === 'opencode') return { agentId: 'codex', ...lens }
  return {
    agentId: seat.agentId,
    ...(typeof seat.model === 'string' && seat.model ? { model: seat.model } : {}),
    ...(typeof seat.reasoningEffort === 'string' && seat.reasoningEffort ? { reasoningEffort: seat.reasoningEffort } : {}),
    ...lens
  }
}

export function normalizeCrewWorkflow(value: unknown): CrewWorkflow {
  const input = value && typeof value === 'object' ? value as Record<string, unknown> : {}
  const roles: CrewWorkflow['roles'] = {}
  if (input.roles && typeof input.roles === 'object') {
    for (const [role, seats] of Object.entries(input.roles as Record<string, unknown>)) {
      if (!isCrewRole(role) || !Array.isArray(seats)) continue
      roles[role] = seats.map(normalizeSeat).filter((seat): seat is CrewSeat => seat !== null).slice(0, 12)
    }
  }
  const integer = (raw: unknown, min: number, max: number, fallback: number): number =>
    typeof raw === 'number' && Number.isInteger(raw) && raw >= min && raw <= max ? raw : fallback
  return {
    roles,
    maxRounds: integer(input.maxRounds, 0, 10, DEFAULT_CREW_MAX_ROUNDS),
    maxParallelSessions: integer(input.maxParallelSessions, 1, 16, DEFAULT_CREW_MAX_PARALLEL_SESSIONS),
    ...(typeof input.confirmTriage === 'boolean' ? { confirmTriage: input.confirmTriage } : {}),
    ...(typeof input.reviewFix === 'boolean' ? { reviewFix: input.reviewFix } : {}),
    ...(typeof input.evalCommand === 'string' && input.evalCommand.trim() ? { evalCommand: input.evalCommand.trim().slice(0, 2000) } : {}),
    ...(typeof input.budgetUsd === 'number' && input.budgetUsd > 0 && input.budgetUsd <= 100_000 ? { budgetUsd: input.budgetUsd } : {})
  }
}

export function normalizeCrewDefaults(value: unknown): CrewDefaults {
  const input = value && typeof value === 'object' ? value as Record<string, unknown> : {}
  const presets = Array.isArray(input.presets) ? input.presets.flatMap((preset): CrewPreset[] => {
    if (!preset || typeof preset !== 'object') return []
    const entry = preset as Record<string, unknown>
    if (typeof entry.name !== 'string' || !entry.name.trim() || !isCrewPattern(entry.pattern)) return []
    return [{ name: entry.name.trim().slice(0, 60), pattern: entry.pattern, workflow: normalizeCrewWorkflow(entry.workflow) }]
  }).slice(0, 20) : []
  const key = input.defaultWorkflow
  const valid = isCrewPatternChoice(key) || presets.some((preset) => key === crewPresetKey(preset))
  return { workflow: normalizeCrewWorkflow(input.workflow), presets, ...(valid && typeof key === 'string' ? { defaultWorkflow: key } : {}) }
}

export function crewPresetKey(preset: CrewPreset): string {
  return `preset:${preset.name}`
}

export function isCrewPatternChoice(value: unknown): value is CrewPatternChoice {
  return value === 'auto' || isCrewPattern(value)
}

/** Fills empty roles from a fallback seat, so a pattern can start from the workspace defaults. */
export function crewWorkflowFor(pattern: CrewPatternChoice, workflow: CrewWorkflow, fallback: CrewSeat): CrewWorkflow {
  if (pattern === 'auto') return workflow
  const roles: CrewWorkflow['roles'] = {}
  for (const { role, min } of CREW_PATTERN_ROLES[pattern]) {
    const seats = workflow.roles[role] ?? []
    roles[role] = seats.length >= min ? seats : [...seats, ...Array.from({ length: min - seats.length }, () => fallback)]
  }
  return { ...workflow, roles }
}

/** What triage decided, stored as a crew result of kind "triage". */
export interface CrewTriage {
  complexity: CrewComplexity
  pattern: CrewPattern
  reviewers: boolean
  reasons: string[]
  quotes: string[]
  /** Set when code changed the model's choice, e.g. best of N without a check command. */
  adjusted?: string
  signals: CrewSignals
}

/** Facts the server computes for triage, so the choice does not rest on the model's guess alone. */
export interface CrewSignals {
  hasCheckCommand: boolean
  parts: string[]
  mentionedParts: string[]
  requestWords: number
  fileReferences: number
  images: number
  designRequest: boolean
}

export interface CrewLanePlan {
  lanes: { name: string; paths: string[]; quotes: string[]; summary: string }[]
}

export interface CrewScore {
  workerId: string
  headCommit?: string
  changed: boolean
  checkPassed?: boolean
  evalPassed?: boolean
  additions: number
  deletions: number
  filesChanged: number
  output?: string
  winner?: boolean
}

export interface CrewProposal {
  title: string
  body: string
  /** Set once votes are in; hidden from jurors. */
  label?: string
  synthesis?: boolean
}

export interface CrewVote {
  ranking: string[]
  rationale: string
}

export interface CrewFindingSet {
  lens: string
  summary: string
  findings: CrewFinding[]
}

/** Recognises an explicit pattern prefix such as "/verify" at the start of a prompt. */
export const CREW_PROMPT_PREFIXES: Record<string, CrewPattern> = {
  '/single': 'single', '/verify': 'builder-verifier', '/lanes': 'lanes', '/best-of': 'best-of-n', '/council': 'council', '/superteam': 'super-team'
}

export function parseCrewPrefix(prompt: string): { pattern: CrewPattern; prompt: string } | null {
  const match = /^\s*(\/[a-z-]+)(?=\s|$)/.exec(prompt)
  const pattern = match ? CREW_PROMPT_PREFIXES[match[1]] : undefined
  return pattern ? { pattern, prompt: prompt.slice(match![0].length).trimStart() } : null
}

export const CREW_PATTERN_SUMMARY: Record<CrewPatternChoice, string> = {
  auto: 'Let Anvil choose', single: 'One builder', 'builder-verifier': 'Build, then check',
  lanes: 'Split work in parallel', 'best-of-n': 'Compare attempts', council: 'Vote on a plan', 'super-team': 'Plan, build, verify and review'
}

export interface CrewRequest {
  prompt: string
  /** A pattern or a saved workflow's key. */
  selection?: string
  /** The agent and model picked for this task. */
  seat: CrewSeat
  defaults: CrewDefaults
  /** Why this task cannot run a crew. */
  unavailable?: string
}

export interface ResolvedCrewRequest {
  prompt: string
  /** The seat that leads the task. */
  seat: CrewSeat
  /** The workflow brings its own builder, so the picked seat is not used for it. */
  configured: boolean
  prefixed: boolean
  crew?: CrewStartInput
}

export function resolveCrewRequest({ prompt, selection = 'single', seat, defaults, unavailable }: CrewRequest): ResolvedCrewRequest {
  if (unavailable) return { prompt, seat, configured: false, prefixed: false }
  const preset = defaults.presets.find((entry) => crewPresetKey(entry) === selection)
  const base = preset?.workflow ?? defaults.workflow
  const prefixed = parseCrewPrefix(prompt)
  const pattern = prefixed?.pattern ?? preset?.pattern ?? (isCrewPatternChoice(selection) ? selection : 'single')
  const configured = base.roles.builder?.[0]
  const builder = configured ?? seat
  const workflow = crewWorkflowFor(pattern, { ...base, roles: { ...base.roles, builder: [builder] } }, seat)
  const lead = workflow.roles.builder?.[0] ?? workflow.roles.orchestrator?.[0] ?? workflow.roles.candidate?.[0] ?? builder
  return {
    prompt: prefixed?.prompt ?? prompt, seat: lead, configured: Boolean(configured), prefixed: Boolean(prefixed),
    ...(pattern === 'single' && !workflow.roles.reviewer?.length ? {} : { crew: { pattern, workflow } })
  }
}

/** A way to run a new task. Its id goes into tasks:start as the workflow. */
export interface WorkflowOption {
  id: string
  kind: 'agent' | 'crew' | 'factory'
  label: string
  description: string
  /** The builder this workflow uses in place of the agent picked for the task. */
  seat?: CrewSeat
  error?: string
}

export interface WorkflowOptions {
  selected: string
  options: WorkflowOption[]
}

/** Every role the default workflow may fill, in display order. */
export const CREW_DEFAULT_ROLES: CrewRole[] = ['orchestrator', 'verifier', 'candidate', 'lane', 'seat', 'juror', 'reviewer']

/** One problem for the user to act on, merged from every reviewer and verifier that reported it. */
export interface CrewIssue {
  key: string
  severity: CrewFindingSeverity
  body: string
  file?: string
  line?: number
  /** Who reported it: lens names, or "Verifier". */
  sources: string[]
  workerIds: string[]
  refs: { resultId: string; index: number }[]
  state: 'open' | CrewFindingState
}

export interface CrewResolveInput {
  taskId: string
  keys: string[]
  state: 'open' | 'dismissed'
}

export interface CrewFixInput {
  taskId: string
  keys: string[]
}

const SEVERITY_RANK: Record<CrewFindingSeverity, number> = { high: 0, medium: 1, low: 2 }

function comparable(body: string): string {
  return body.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim().slice(0, 60)
}

/** The findings of the latest review and the latest failed verification, merged where they describe the same place. */
export function crewIssues(results: CrewResult[]): CrewIssue[] {
  const latest = (kind: CrewResultKind): CrewResult[] => {
    const all = results.filter((result) => result.kind === kind && result.workerId)
    const round = Math.max(-1, ...all.map((result) => result.round))
    const byWorker = new Map<string, CrewResult>()
    for (const result of all) if (result.round === round) byWorker.set(result.workerId!, result)
    return [...byWorker.values()]
  }
  const issues: (CrewIssue & { states: (CrewFindingState | undefined)[] })[] = []
  const add = (result: CrewResult, source: string, findings: CrewFinding[]): void => {
    findings.forEach((finding, index) => {
      const ref = { resultId: result.id, index }
      const match = issues.find((issue) => issue.file === finding.file && issue.line === finding.line &&
        ((finding.file !== undefined && finding.line !== undefined) || comparable(issue.body) === comparable(finding.body)))
      if (match) {
        match.refs.push(ref)
        match.states.push(finding.state)
        if (!match.sources.includes(source)) match.sources.push(source)
        if (!match.workerIds.includes(result.workerId!)) match.workerIds.push(result.workerId!)
        if (SEVERITY_RANK[finding.severity] < SEVERITY_RANK[match.severity]) match.severity = finding.severity
        if (!match.body.includes(finding.body)) match.body = `${match.body}\n${finding.body}`
        return
      }
      issues.push({
        key: `${result.id}:${index}`, severity: finding.severity, body: finding.body,
        ...(finding.file === undefined ? {} : { file: finding.file }), ...(finding.line === undefined ? {} : { line: finding.line }),
        sources: [source], workerIds: [result.workerId!], refs: [ref], state: 'open', states: [finding.state]
      })
    })
  }
  for (const result of latest('finding')) {
    const set = result.payload as CrewFindingSet
    add(result, REVIEW_LENS_LABEL[set.lens as ReviewLens] ?? set.lens, set.findings ?? [])
  }
  for (const result of latest('verdict')) {
    const verdict = result.payload as CrewVerdict
    if (verdict.verdict === 'fail') add(result, 'Verifier', verdict.findings ?? [])
  }
  return issues
    .map(({ states, ...issue }) => ({
      ...issue,
      state: states.every((state) => state === 'dismissed') ? 'dismissed' as const : states.every((state) => state !== undefined) ? 'sent' as const : 'open' as const
    }))
    .sort((a, b) => SEVERITY_RANK[a.severity] - SEVERITY_RANK[b.severity])
}
