import {
  AVAILABLE_CREW_PATTERNS, CREW_PATTERN_LABEL, CREW_PATTERN_ROLES, CREW_ROLE_LABEL, DEFAULT_CREW_MAX_PARALLEL_SESSIONS, crewIssues, crewTotals,
  type Crew, type CrewAnswerInput, type CrewFinding, type CrewFindingState, type CrewFixInput, type CrewIssue, type CrewItem, type CrewMessage, type CrewResolveInput, type CrewMessageInput, type CrewPattern, type CrewResultKind, type CrewRole, type CrewSeat,
  type CrewSnapshot, type CrewStartInput, type CrewTurn, type CrewVerdict, type CrewWorker, type CrewWorkflow
} from '@anvil/protocol/crews'
import { randomUUID } from 'node:crypto'
import { join, relative } from 'node:path'
import { temporaryTaskBranch } from '@anvil/protocol/task-branch'
import type { Task, TaskUsage } from '@anvil/protocol/types'
import { isTaskSettled } from '@anvil/protocol/task-settlement'
import { isLocalTask } from '@anvil/protocol/task-checkout'
import { getAgent } from '../agents/registry'
import { resolveWorkspaceExecution } from '../agents/workspace-execution'
import type { ExitInfo, SessionInfo, UsageInfo, WorkerContextInfo } from '../agents/process-manager'
import type { FinalizedCheckout } from '../git'
import type { TaskMergeResult } from '../git/worktrees'
import { promptWithAttachments } from '../task-attachment-storage'
import type { RecordSystemEvent, TaskContext } from '../tasks/context'
import type { TaskCompletion } from '../tasks/completion'
import type { AgentRunJournal } from '../tasks/agent-runs'
import { MAX_RECOVERY_ATTEMPTS, retryDelay } from '../agents/agent-failure'
import {
  installDependencies, linkDependencies, lockfileFingerprint, removeDependencyLinks, runSetupCommand, setupNote, type SetupResult
} from '../tasks/setup'
import { CrewStore } from './crew-store'
import { CREW_WORKER_RESTART_ERROR } from '../store'
import { crewSkill, type CrewTaskSkill } from './skills'
import type { CrewToolOwner } from './tools'
import { COMMIT_THEN_REPORT, LEAVE_UNCOMMITTED_THEN_REPORT, crewFollowupPrompt, crewOpeningPrompt, crewRoutePrompt, crewWorkerPrompt } from './verbatim'
import { CREW_PATTERN_RUNNERS } from './patterns'
import { ORCHESTRATOR_CONTEXT_REFRESHED, orchestratorBriefing, orchestratorSession } from './orchestrator-context'
import { handleCrewTool } from './tool-calls'
import { formatAnswers, questionReply } from './questions'
import { applyTriage, recordTriage, routerTriageLines, startTriage, triageWorkerFinished } from './triage'
import { completeWithReview, issueFixPrompt, reviewWorkerFinished } from './review'

import { parseRoute, parseTriage, type TriageChoice } from './results'
import { JUDGE_ROLES, workerBrief } from './briefs'

export { parseVerdict } from './results'

export interface CrewEngineDependencies extends TaskContext {
  recordSystemEvent: RecordSystemEvent
  finishTask: TaskCompletion
  journal?: AgentRunJournal
  /** Runs scoring commands; tests replace it. */
  runCommand?: (command: string, cwd: string) => Promise<SetupResult>
}

export interface SpawnWorkerOptions {
  role: CrewRole
  label: string
  seat: CrewSeat
  quotes?: string[]
  summary?: string
  /** The orchestrator's brief for this worker; without one, builders and planners get the crew's brief. */
  brief?: string
  /** Use only `brief`, never the crew's: the orchestrator briefed this worker's message itself, or chose not to. */
  ownBriefOnly?: boolean
  scope?: string[]
  cwd?: string
  /** Run in a disposable detached checkout of this commit, sharing the crew's installed dependencies. */
  inspectCommit?: string
  /** Run in its own writable worktree and branch, started from the crew's starting commit. */
  isolate?: boolean
  /** Facts from Anvil for the worker's prompt, such as commits and commands. */
  anvilContext?: string[]
  /** A one-off skill instead of the role's own. */
  skill?: CrewTaskSkill
}

/** What a pattern module can do; the engine owns every prompt, checkout and dispatch. */
export interface CrewPatternContext {
  crews: CrewStore
  spawnWorker(taskId: string, options: SpawnWorkerOptions): Promise<CrewWorker>
  /** Resumes a worker's own session with a prompt Anvil wrote. */
  resumeWorker(taskId: string, workerId: string, prompt: string): void
  /** Commits whatever the crew worktree holds and returns its head commit. */
  commitWork(taskId: string): Promise<string>
  /** Commits an isolated worker's worktree onto its own branch. */
  commitWorker(taskId: string, workerId: string): Promise<FinalizedCheckout>
  /** Removes a worker's own checkout; its branch stays unless asked. */
  releaseWorker(taskId: string, workerId: string, deleteBranch?: boolean): Promise<void>
  resetCrewBranch(taskId: string, commit: string): Promise<void>
  mergeWorker(taskId: string, workerId: string, message: string): Promise<TaskMergeResult>
  concludeMerge(taskId: string): Promise<{ unresolved: string[]; headCommit: string }>
  changedFiles(taskId: string, from: string, to: string): Promise<string[]>
  /** Lines that put the change itself in a worker's prompt, so checking it does not start with exploring it. */
  changeContext(taskId: string, from: string | undefined, to: string): Promise<string[]>
  workerBaseCommit(taskId: string, workerId: string): string | undefined
  mergeCwd(taskId: string): string | undefined
  runCommand(command: string, cwd: string): Promise<SetupResult>
  verdict(taskId: string, workerId: string, round: number): CrewVerdict | undefined
  result<T>(taskId: string, kind: CrewResultKind, workerId: string, round: number): T | undefined
  addResult(taskId: string, kind: CrewResultKind, payload: unknown, workerId?: string): void
  /** Workers of a role started in a round, the current one by default. */
  workersOf(taskId: string, role: CrewRole, round?: number): CrewWorker[]
  checkCommand(taskId: string): string | undefined
  taskBaseCommit(taskId: string): string | undefined
  task(taskId: string): Task | undefined
  imageCount(taskId: string): number
  fallbackSeat(crew: Crew): CrewSeat
  /** Ends the crew now, skipping any review stage. */
  finish(taskId: string, outcome: 'succeeded' | 'failed' | 'cancelled', error?: string): Promise<void>
  /** Ends a successful run, after reviewers when the workflow or the change size calls for them. */
  complete(taskId: string): Promise<void>
  /** Starts another pattern on the same crew, e.g. a fallback or the user's choice. */
  switchPattern(taskId: string, pattern: CrewPattern, reason: string): Promise<void>
  setStage(taskId: string, stage: string, round?: number): Crew
  note(taskId: string, kind: 'done' | 'in_progress' | 'question', title: string, body?: string, workerId?: string): void
  recordEvent(taskId: string, text: string): void
}

export interface CrewPatternRunner {
  start(context: CrewPatternContext, crew: Crew): void | Promise<void>
  onWorkerFinished(context: CrewPatternContext, crew: Crew, worker: CrewWorker, exit: ExitInfo): void | Promise<void>
  /** Who receives a follow-up the user did not address to anyone. Empty means Anvil starts a follow-up builder. */
  recipients?(crew: Crew, workers: CrewWorker[]): CrewWorker[]
  /** Runs before a user message reopens the crew. */
  onUserMessage?(context: CrewPatternContext, crew: Crew): void
}

export interface CrewEngine {
  crews: CrewStore
  /** Called by tasks:start once the task row exists. */
  start(task: Task, input: CrewStartInput, userRequest: string): void
  snapshot(taskId: string): CrewSnapshot
  message(input: CrewMessageInput): Promise<CrewMessage>
  answer(input: CrewAnswerInput): Promise<void>
  /** Accepts or overrides triage, or switches a stopped crew to another pattern. */
  choose(input: { taskId: string; pattern: CrewPattern }): Promise<void>
  /** Keeps another best-of-N candidate instead of the one Anvil scored highest. */
  pick(input: { taskId: string; workerId: string }): Promise<void>
  /** Dismisses findings the user disagrees with, or restores them. */
  resolve(input: CrewResolveInput): Promise<void>
  /** Sends the findings the user chose back to the builder. */
  fix(input: CrewFixInput): Promise<void>
  cancel(taskId: string): boolean
  callTool(owner: CrewToolOwner, name: string, args: Record<string, unknown>): unknown
  isCrewTask(taskId: string): boolean
  resumeInterrupted(taskId: string, workerIds: string[], prompt: string): void
}

export function validateCrewStart(input: CrewStartInput): void {
  if (input.pattern !== 'auto' && !AVAILABLE_CREW_PATTERNS.includes(input.pattern)) throw new Error(`The ${input.pattern} pattern is not available`)
  let seats = 0
  for (const [role, entries] of Object.entries(input.workflow.roles)) {
    for (const seat of entries ?? []) {
      const agent = getAgent(seat.agentId)
      if (!agent) throw new Error(`Unknown agent for ${role}: ${seat.agentId}`)
      if (!agent.executionProtocol) throw new Error(`${agent.label} cannot run as a crew worker`)
      seats++
    }
  }
  if (input.pattern === 'auto') {
    if (!input.workflow.roles.builder?.length) throw new Error('Choose a builder for the crew')
    return
  }
  for (const { role, min, max } of CREW_PATTERN_ROLES[input.pattern]) {
    const count = input.workflow.roles[role]?.length ?? 0
    const label = CREW_ROLE_LABEL[role].toLowerCase()
    if (count < min) throw new Error(min === 1 ? `Choose ${/^[aeiou]/.test(label) ? 'an' : 'a'} ${label} for the crew` : `Choose at least ${min} ${label}s for the crew`)
    if (count > max) throw new Error(`Choose at most ${max} ${label}${max === 1 ? '' : 's'} for the crew`)
  }
  if (!seats) throw new Error('Choose at least one agent for the crew')
}

/** Fills the roles a pattern needs from a fallback seat, keeping every role already chosen. */
export function fillWorkflow(pattern: CrewPattern, workflow: CrewWorkflow, fallback: CrewSeat): CrewWorkflow {
  const roles: CrewWorkflow['roles'] = { ...workflow.roles }
  for (const { role, min, max } of CREW_PATTERN_ROLES[pattern]) {
    const seats = (roles[role] ?? []).slice(0, max)
    roles[role] = seats.length >= min ? seats : [...seats, ...Array.from({ length: min - seats.length }, () => fallback)]
  }
  return { ...workflow, roles }
}

/** Builders compact well before the model's full window, since every turn re-reads the whole context. */
const BUILDER_COMPACT_WINDOW = 160_000
const INLINE_DIFF_CHARS = 40_000
const BUILDING_ROLES = new Set<CrewRole>(['builder', 'lane', 'candidate'])

interface PendingRoute {
  messageId: string
  started?: boolean
  reminded?: boolean
}

const PATTERN_OPENING: Record<CrewPattern, string> = {
  single: 'one builder, who makes the change',
  'builder-verifier': 'a builder, whose work verifiers then check against the request',
  lanes: 'a planner that splits the request into lanes, each built by its own agent',
  'best-of-n': 'several builders who each attempt the whole request; Anvil keeps the best attempt',
  council: 'council seats who each propose a plan; jurors vote and one builder implements the winner',
  'super-team': 'a council that plans, then a builder, verifiers and reviewers'
}

const WORKER_STATE: Record<CrewWorker['status'], string> = {
  queued: 'waiting to start', running: 'working now', succeeded: 'finished its last turn', failed: 'failed', cancelled: 'stopped', blocked: 'blocked'
}

function closeTurns(turns: CrewTurn[] | undefined): CrewTurn[] | undefined {
  return turns?.map((turn) => turn.endedAt === undefined ? { ...turn, endedAt: Date.now() } : turn)
}

const MERGE_CHECKOUT = 'merge'

interface MergeCheckout {
  path: string
  cwd: string
  base: string
  branchName?: string
  dependencies?: string
}

function checkoutName(workerId: string): string {
  return `w${workerId.replace(/-/g, '').slice(0, 12)}`
}

/** Runs crew patterns as several agent sessions inside one task. */
export function registerCrewEngine(deps: CrewEngineDependencies): CrewEngine {
  const { store, agentProcesses, gitDelivery, send, recordSystemEvent, finishTask, journal } = deps
  const crews = new CrewStore(store)
  const usageBaselines = new Map<string, TaskUsage>()
  const usageTurns = new Map<string, { id: string; startedAt: number }>()
  const finishing = new Set<string>()
  const queuedTurns = new Map<string, { prompt: string; resume: boolean }>()
  const workerContext = new Map<string, string[]>()
  const workerSkills = new Map<string, CrewTaskSkill>()
  const mainSetup = new Map<string, SetupResult | undefined>()
  const workerBases = new Map<string, string>()
  const mergeCheckouts = new Map<string, MergeCheckout>()
  const landed = new Map<string, { commit: string; head: string }>()
  const commitBases = new Map<string, string>()
  const reminded = new Set<string>()
  const pendingRoutes = new Map<string, PendingRoute[]>()
  const idleStates = new Map<string, {
    status: Crew['status']
    stage: string
    task: Pick<Task, 'status' | 'deliveryStatus' | 'error' | 'deliveryError' | 'endedAt'>
    execution?: Pick<NonNullable<ReturnType<typeof store.getTaskExecution>>, 'phase' | 'error'>
  }>()
  const sideTurns = new Set<string>()
  const openings = new Set<string>()
  const openingAnswers = new Set<string>()
  const workerRetries = new Map<string, { attempt: number; timer?: ReturnType<typeof setTimeout> }>()
  let closing = false
  const clearWorkerRetries = (taskId: string): void => {
    for (const [key, pending] of workerRetries) {
      if (!key.startsWith(`${taskId}:`)) continue
      clearTimeout(pending.timer)
      workerRetries.delete(key)
      journal?.cancelRetry(taskId, key.slice(taskId.length + 1))
    }
  }
  agentProcesses.on('closing', () => {
    closing = true
    for (const pending of workerRetries.values()) clearTimeout(pending.timer)
    workerRetries.clear()
  })

  const broadcast = (taskId: string): void => {
    if (!store.getTask(taskId) || !crews.get(taskId)) return
    send('crew:updated', crews.snapshot(taskId))
  }
  const publishTask = (taskId: string): void => {
    const task = store.getTask(taskId)
    if (task) send('task:updated', task)
  }
  const recordEvent: CrewPatternContext['recordEvent'] = (taskId, text) => recordSystemEvent(taskId, text)

  const workerLabel = (worker: CrewWorker): string => {
    const agent = getAgent(worker.agentId)
    return `${worker.label} · ${agent?.label ?? worker.agentId}${worker.model ? ` · ${worker.model}` : ''}`
  }

  const parallelLimit = (crew: Crew): number => crew.workflow.maxParallelSessions ?? DEFAULT_CREW_MAX_PARALLEL_SESSIONS

  const userContext = (task: Task, crew: Crew): string => {
    const attached = task.prompt.startsWith(crew.userRequest) ? task.prompt.slice(crew.userRequest.length).trim() : ''
    const state = store.getTaskExecution(task.id)
    const attachments = state?.hasAttachments ? store.taskAttachments.read(task.id) : undefined
    return promptWithAttachments(attached, attachments).trim()
  }

  const orchestratorAnswers = (taskId: string): string[] => {
    const routers = new Set(crews.workers(taskId).filter(isRouter).map((worker) => worker.id))
    return crews.items(taskId)
      .filter((item) => item.kind === 'answer' && item.workerId && routers.has(item.workerId) && item.reply)
      .slice(-3)
      .map((item) => item.reply!.length > 6000 ? `${item.reply!.slice(0, 6000)}\n[...]` : item.reply!)
  }

  const initialPrompt = (task: Task, crew: Crew, worker: CrewWorker, messageBrief?: string): string => {
    const key = `${task.id}:${worker.id}`
    const prompt = crewWorkerPrompt({
      userRequest: crew.userRequest,
      followups: crews.messagesFor(task.id, worker.id),
      role: worker.role,
      label: worker.label,
      assignment: worker.assignment,
      skill: crewSkill(worker.role, { lens: worker.lens, task: workerSkills.get(key), local: sharesLocalCheckout(task, worker.cwd) }),
      anvilContext: workerContext.get(key),
      answers: isRouter(worker) ? [] : orchestratorAnswers(task.id),
      messageBrief
    })
    const context = userContext(task, crew)
    return context ? `${prompt}\n\n## Context the user attached\n${context}` : prompt
  }

  const projectFor = (task: Task) => store.getProjects(task.workspaceId).find((project) => project.id === task.projectId)

  const sharesLocalCheckout = (task: Task, cwd: string | undefined): boolean => isLocalTask(task) && (cwd ?? task.cwd) === task.cwd

  const forCheckout = (task: Task, cwd: string | undefined, text: string): string =>
    sharesLocalCheckout(task, cwd) ? text.replaceAll(COMMIT_THEN_REPORT, LEAVE_UNCOMMITTED_THEN_REPORT) : text

  const runTurn = (taskId: string, worker: CrewWorker, prompt: string, resume: boolean): void => {
    const task = store.getTask(taskId)
    const agent = getAgent(worker.agentId)
    if (!task || !agent) return
    const state = store.getTaskExecution(taskId)
    const images = !resume && state?.hasImages ? store.taskImages.read(taskId) : undefined
    const startedAt = Date.now()
    crews.updateWorker(taskId, worker.id, {
      status: 'running', startedAt: worker.startedAt ?? startedAt, endedAt: undefined, error: undefined,
      turns: [...(crews.worker(taskId, worker.id)?.turns ?? []), { startedAt }]
    })
    try {
      agentProcesses.start({
        workspace: resolveWorkspaceExecution(store, task.workspaceId),
        taskId,
        workerId: worker.id,
        agent,
        prompt,
        images,
        model: worker.model,
        reasoningEffort: worker.reasoningEffort,
        cwd: worker.cwd ?? task.cwd,
        projectPath: projectFor(task)?.path,
        issueTracker: false,
        ...(BUILDING_ROLES.has(worker.role) ? { compactWindow: BUILDER_COMPACT_WINDOW } : {}),
        ...(resume && worker.sessionId ? { resumeSessionId: worker.sessionId } : {})
      })
      recordSystemEvent(taskId, `${workerLabel(worker)} started.`)
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      crews.updateWorker(taskId, worker.id, { status: 'failed', error: message, endedAt: Date.now(), turns: closeTurns(crews.worker(taskId, worker.id)?.turns) })
      recordSystemEvent(taskId, `${workerLabel(worker)} could not start: ${message}`, 'delivery', 'error')
      void handleWorkerExit({ taskId, workerId: worker.id, code: null, cancelled: false, error: message })
    }
    broadcast(taskId)
  }

  /** Starts queued turns while the crew stays under its parallel session limit. */
  const dispatch = (taskId: string): void => {
    const crew = crews.get(taskId)
    if (!crew || crew.status !== 'running') return
    const workers = crews.workers(taskId)
    const routers = new Set(workers.filter((worker) => worker.assignment.duty === 'route').map((worker) => worker.id))
    let running = agentProcesses.runningWorkers(taskId).filter((id) => !routers.has(id)).length
    for (const worker of workers) {
      if (running >= parallelLimit(crew)) break
      const turn = queuedTurns.get(`${taskId}:${worker.id}`)
      if (worker.status !== 'queued' || !turn) continue
      queuedTurns.delete(`${taskId}:${worker.id}`)
      runTurn(taskId, worker, turn.prompt, turn.resume)
      running++
    }
  }

  const queueTurn = (taskId: string, worker: CrewWorker, prompt: string, resume: boolean): void => {
    crews.updateWorker(taskId, worker.id, { status: 'queued' })
    queuedTurns.set(`${taskId}:${worker.id}`, { prompt, resume })
    dispatch(taskId)
  }

  const note: CrewPatternContext['note'] = (taskId, kind, title, body, workerId) => {
    crews.addItem(taskId, { kind, title, ...(body ? { body } : {}), ...(workerId ? { workerId } : {}) })
    broadcast(taskId)
  }

  const setStage: CrewPatternContext['setStage'] = (taskId, stage, round) => {
    const crew = crews.update(taskId, { stage, ...(round === undefined ? {} : { round }) })
    broadcast(taskId)
    return crew
  }

  const requireProject = (taskId: string) => {
    const task = store.getTask(taskId)
    if (!task) throw new Error('Task not found')
    const project = projectFor(task)
    if (!project) throw new Error('Task project is unavailable')
    return { task, project }
  }

  const stillRunning = (taskId: string) => (): void => {
    if (crews.get(taskId)?.status !== 'running') throw new Error('The crew stopped')
  }

  const recordSetup = (taskId: string) => (text: string, failed: boolean): void =>
    recordSystemEvent(taskId, text, undefined, failed ? 'error' : undefined)

  const shareDependencies = async (task: Task, project: NonNullable<ReturnType<typeof projectFor>>, checkout: { path: string; cwd: string }): Promise<string> => {
    const local = isLocalTask(task)
    if (task.cwd && await lockfileFingerprint(task.cwd) === await lockfileFingerprint(checkout.cwd)) {
      const root = local ? join(task.cwd, relative(checkout.cwd, checkout.path)) : gitDelivery.taskWorktreePath(task.id)
      const links = await linkDependencies(root, checkout.path)
      if (!local) return setupNote(undefined, 'the crew worktree')
      if (links.length) return setupNote(undefined, 'the user\'s local checkout')
    }
    return setupNote(await installDependencies(project, checkout.cwd, recordSetup(task.id)))
  }

  const spawnWorker: CrewPatternContext['spawnWorker'] = async (taskId, options) => {
    const { task, project } = requireProject(taskId)
    const crew = crews.require(taskId)
    const brief = workerBrief(options.role, options.brief, crew.brief, options.ownBriefOnly)
    let worker = crews.addWorker({
      taskId,
      role: options.role,
      label: options.label,
      agentId: options.seat.agentId,
      ...(options.seat.model ? { model: options.seat.model } : {}),
      ...(options.seat.reasoningEffort ? { reasoningEffort: options.seat.reasoningEffort } : {}),
      ...(options.seat.lens ? { lens: options.seat.lens } : {}),
      status: 'queued',
      assignment: {
        quotes: options.quotes ?? [],
        ...(options.summary ? { summary: options.summary } : {}),
        ...(brief ? { brief } : {}),
        ...(options.scope?.length ? { scope: options.scope } : {}),
        round: crew.round
      },
      cwd: options.cwd ?? task.cwd
    })
    const key = `${taskId}:${worker.id}`
    if (options.skill) workerSkills.set(key, options.skill)
    broadcast(taskId)
    let dependencies: string
    try {
      const merge = mergeCheckouts.get(taskId)
      if (options.inspectCommit) {
        const checkout = await gitDelivery.addInspectionWorktree(project.path, taskId, checkoutName(worker.id), options.inspectCommit, stillRunning(taskId))
        worker = crews.updateWorker(taskId, worker.id, { cwd: checkout.cwd })
        dependencies = await shareDependencies(task, project, checkout)
      } else if (options.isolate) {
        const base = isLocalTask(task) ? await gitDelivery.snapshotCheckout(project.path, taskId) : task.baseCommit
        if (!base) throw new Error('The crew has no starting commit')
        workerBases.set(key, base)
        if (isLocalTask(task)) landed.delete(taskId)
        const checkout = await gitDelivery.addWorkerWorktree(project.path, taskId, checkoutName(worker.id), base, stillRunning(taskId))
        worker = crews.updateWorker(taskId, worker.id, { cwd: checkout.cwd })
        recordSystemEvent(taskId, `${worker.label} checkout: ${checkout.cwd}\nBranch: ${checkout.branchName}`)
        dependencies = setupNote(await installDependencies(project, checkout.cwd, recordSetup(taskId)))
      } else if (merge && worker.cwd === merge.cwd) {
        merge.dependencies ??= await shareDependencies(task, project, merge)
        dependencies = merge.dependencies
      } else {
        dependencies = mainSetup.has(taskId) ? setupNote(mainSetup.get(taskId)) : ''
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      crews.updateWorker(taskId, worker.id, { status: 'failed', error: message, endedAt: Date.now() })
      broadcast(taskId)
      throw error
    }
    workerContext.set(key, [...(options.anvilContext ?? []).map((line) => forCheckout(task, worker.cwd, line)), ...(dependencies ? [dependencies] : [])])
    if (crews.get(taskId)?.status !== 'running') return worker
    queueTurn(taskId, worker, initialPrompt(task, crew, worker), false)
    return crews.worker(taskId, worker.id) ?? worker
  }

  const ownsCheckout = (task: Task, worker: CrewWorker): boolean =>
    Boolean(worker.cwd && worker.cwd !== task.cwd &&
      (worker.cwd.includes(`${task.id}-${checkoutName(worker.id)}`) || worker.cwd.includes(`${task.id}-${MERGE_CHECKOUT}`)))

  const releaseWorker: CrewPatternContext['releaseWorker'] = async (taskId, workerId, deleteBranch = false) => {
    const task = store.getTask(taskId)
    const worker = crews.worker(taskId, workerId)
    if (!task || !worker || !ownsCheckout(task, worker)) return
    const project = projectFor(task)
    if (!project) return
    try {
      await removeDependencyLinks(gitDelivery.crewCheckoutPath(taskId, checkoutName(workerId)))
      await gitDelivery.removeCrewCheckout(project.path, taskId, checkoutName(workerId), deleteBranch)
    } catch (error) {
      console.warn('Could not remove a crew checkout:', error)
    }
  }

  const resumeWorker: CrewPatternContext['resumeWorker'] = (taskId, workerId, prompt) => {
    const worker = crews.worker(taskId, workerId)
    if (!worker) throw new Error('Crew worker not found')
    const task = store.getTask(taskId)
    queueTurn(taskId, worker, task ? forCheckout(task, worker.cwd, prompt) : prompt, Boolean(worker.sessionId))
  }

  const updateDelivery = (taskId: string, delivery: FinalizedCheckout): void => {
    const updated = store.updateTask(taskId, {
      headCommit: delivery.headCommit, filesChanged: delivery.filesChanged, additions: delivery.additions, deletions: delivery.deletions
    })
    if (updated) send('task:updated', updated)
  }

  const releaseMergeCheckout = async (taskId: string, deleteBranch: boolean): Promise<void> => {
    const merge = mergeCheckouts.get(taskId)
    const task = store.getTask(taskId)
    const project = task && projectFor(task)
    if (!merge) return
    mergeCheckouts.delete(taskId)
    if (!project) return
    try {
      await removeDependencyLinks(merge.path)
      await gitDelivery.removeCrewCheckout(project.path, taskId, MERGE_CHECKOUT, deleteBranch)
    } catch (error) {
      console.warn('Could not remove a crew merge checkout:', error)
    }
  }

  const unlinkMergeDependencies = async (taskId: string): Promise<void> => {
    const merge = mergeCheckouts.get(taskId)
    if (!merge) return
    await removeDependencyLinks(merge.path)
    merge.dependencies = undefined
  }

  const landMerge = async (taskId: string, task: Task, projectPath: string): Promise<void> => {
    const merge = mergeCheckouts.get(taskId)
    if (!merge) return
    await unlinkMergeDependencies(taskId)
    const merged = await gitDelivery.commitWorkerWorktree(projectPath, taskId, MERGE_CHECKOUT, merge.base, task.title)
    try {
      await gitDelivery.applyToCheckout(projectPath, merge.base, merged.headCommit)
    } catch (error) {
      await releaseMergeCheckout(taskId, false)
      throw new Error(`${error instanceof Error ? error.message : String(error)}${merge.branchName ? ` The merged lanes are kept on the branch ${merge.branchName}.` : ''}`)
    }
    await releaseMergeCheckout(taskId, true)
  }

  const commitLocal = async (taskId: string, task: Task, projectPath: string, landing?: string): Promise<string> => {
    await landMerge(taskId, task, projectPath)
    const headCommit = await gitDelivery.snapshotCheckout(projectPath, taskId)
    if (landing) landed.set(taskId, { commit: landing, head: headCommit })
    else if (landed.has(taskId) && landed.get(taskId)!.head !== headCommit) landed.set(taskId, { commit: headCommit, head: headCommit })
    const changed = task.baseCommit ? await gitDelivery.changedPaths(projectPath, task.baseCommit, headCommit) : (store.getTask(taskId) ?? task).reviewPaths ?? []
    const diff = await gitDelivery.getWorkingTreeDiff(projectPath, changed)
    const updated = store.updateTask(taskId, {
      headCommit, reviewPaths: diff.paths, filesChanged: diff.filesChanged, additions: diff.additions, deletions: diff.deletions
    })
    if (updated) send('task:updated', updated)
    return headCommit
  }

  const commitWork: CrewPatternContext['commitWork'] = async (taskId) => {
    const { task, project } = requireProject(taskId)
    if (isLocalTask(task)) return commitLocal(taskId, task, project.path)
    if (!task.branchName || !task.baseCommit) throw new Error('The crew has no branch to commit to')
    const delivery = await gitDelivery.finalizeBranch(project.path, taskId, task.branchName, task.baseBranch, task.baseCommit, task.title, {
      onFinisherCommand: (command) => recordSystemEvent(taskId, command, 'did_not_commit')
    })
    updateDelivery(taskId, delivery)
    return delivery.headCommit
  }

  const commitWorker: CrewPatternContext['commitWorker'] = async (taskId, workerId) => {
    const { task, project } = requireProject(taskId)
    const worker = crews.worker(taskId, workerId)
    const base = workerBases.get(`${taskId}:${workerId}`) ?? task.baseCommit
    if (!worker || !base) throw new Error('Crew worker not found')
    const delivery = await gitDelivery.commitWorkerWorktree(project.path, taskId, checkoutName(workerId), base, `${task.title} (${worker.label})`, {
      onFinisherCommand: (command) => recordSystemEvent(taskId, `${worker.label}: ${command}`, 'did_not_commit')
    })
    commitBases.set(`${taskId}:${delivery.headCommit}`, base)
    return delivery
  }

  const resetCrewBranch: CrewPatternContext['resetCrewBranch'] = async (taskId, commit) => {
    const { task, project } = requireProject(taskId)
    if (isLocalTask(task)) {
      const from = landed.get(taskId)?.commit ?? commitBases.get(`${taskId}:${commit}`) ?? task.headCommit ?? task.baseCommit
      if (!from) throw new Error('The crew has no starting commit')
      await gitDelivery.applyToCheckout(project.path, from, commit)
      await commitLocal(taskId, task, project.path, commit)
      return
    }
    await gitDelivery.resetTaskWorktree(project.path, taskId, commit)
    await commitWork(taskId)
  }

  const mergeWorker: CrewPatternContext['mergeWorker'] = async (taskId, workerId, message) => {
    const { task, project } = requireProject(taskId)
    const branch = temporaryTaskBranch(`${taskId}-${checkoutName(workerId)}`)
    if (!isLocalTask(task)) return gitDelivery.mergeIntoTaskWorktree(project.path, taskId, branch, message)
    if (!mergeCheckouts.has(taskId)) {
      const base = await gitDelivery.snapshotCheckout(project.path, taskId)
      const checkout = await gitDelivery.addWorkerWorktree(project.path, taskId, MERGE_CHECKOUT, base, stillRunning(taskId))
      mergeCheckouts.set(taskId, { ...checkout, base })
    }
    return gitDelivery.mergeIntoTaskWorktree(project.path, taskId, branch, message, MERGE_CHECKOUT)
  }

  const concludeMerge: CrewPatternContext['concludeMerge'] = async (taskId) => {
    const { task, project } = requireProject(taskId)
    await unlinkMergeDependencies(taskId)
    return gitDelivery.concludeTaskMerge(project.path, taskId, isLocalTask(task) ? MERGE_CHECKOUT : undefined)
  }

  const workerBaseCommit: CrewPatternContext['workerBaseCommit'] = (taskId, workerId) =>
    workerBases.get(`${taskId}:${workerId}`) ?? store.getTask(taskId)?.baseCommit

  const mergeCwd: CrewPatternContext['mergeCwd'] = (taskId) => mergeCheckouts.get(taskId)?.cwd

  const changedFiles: CrewPatternContext['changedFiles'] = async (taskId, from, to) => {
    const { project } = requireProject(taskId)
    return gitDelivery.changedFiles(project.path, from, to)
  }

  const changeContext: CrewPatternContext['changeContext'] = async (taskId, from, to) => {
    if (!from) return []
    try {
      const { project } = requireProject(taskId)
      const diff = await gitDelivery.changeDiff(project.path, from, to, INLINE_DIFF_CHARS)
      if (!diff.stat) return []
      return [
        '', 'Files changed (git diff --stat):', diff.stat,
        ...(diff.patch
          ? ['', 'The full diff follows, so you do not need to fetch it again:', '```diff', diff.patch.trimEnd(), '```']
          : ['', `The diff is too large to include here. Read it one file at a time with \`git diff ${from} ${to} -- <file>\`.`])
      ]
    } catch {
      return []
    }
  }

  const runCommand: CrewPatternContext['runCommand'] = (command, cwd) => (deps.runCommand ?? runSetupCommand)(command, cwd)

  const result: CrewPatternContext['result'] = <T>(taskId: string, kind: CrewResultKind, workerId: string, round: number) =>
    [...crews.results(taskId)].reverse().find((entry) => entry.kind === kind && entry.workerId === workerId && entry.round === round)?.payload as T | undefined

  const verdict: CrewPatternContext['verdict'] = (taskId, workerId, round) => result<CrewVerdict>(taskId, 'verdict', workerId, round)

  const addResult: CrewPatternContext['addResult'] = (taskId, kind, payload, workerId) => {
    crews.addResult(taskId, { kind, payload, round: crews.require(taskId).round, ...(workerId ? { workerId } : {}) })
    broadcast(taskId)
  }

  const workersOf: CrewPatternContext['workersOf'] = (taskId, role, round) => {
    const target = round ?? crews.require(taskId).round
    return crews.workers(taskId).filter((worker) => worker.role === role && (worker.assignment.round ?? 0) === target)
  }

  const checkCommand: CrewPatternContext['checkCommand'] = (taskId) => {
    const task = store.getTask(taskId)
    return task ? projectFor(task)?.checkCommand?.trim() || undefined : undefined
  }

  const fallbackSeat: CrewPatternContext['fallbackSeat'] = (crew) =>
    crew.workflow.roles.builder?.[0] ?? crew.workflow.roles.orchestrator?.[0] ??
    Object.values(crew.workflow.roles).flatMap((seats) => seats ?? [])[0] ?? { agentId: store.getTask(crew.taskId)?.agentId ?? 'codex' }

  const finish: CrewPatternContext['finish'] = async (taskId, outcome, error) => {
    if (finishing.has(taskId)) return
    const crew = crews.get(taskId)
    if (!crew) return
    finishing.add(taskId)
    clearWorkerRetries(taskId)
    idleStates.delete(taskId)
    openings.delete(taskId)
    openingAnswers.delete(taskId)
    if (outcome === 'cancelled') pendingRoutes.delete(taskId)
    for (const key of sideTurns) if (key.startsWith(`${taskId}:`)) sideTurns.delete(key)
    try {
      for (const worker of crews.workers(taskId)) {
        if (worker.status === 'queued') {
          queuedTurns.delete(`${taskId}:${worker.id}`)
          crews.updateWorker(taskId, worker.id, { status: 'cancelled', endedAt: Date.now() })
        }
      }
      for (const worker of crews.workers(taskId)) await releaseWorker(taskId, worker.id)
      await releaseMergeCheckout(taskId, false)
      crews.update(taskId, { status: outcome === 'succeeded' ? 'complete' : outcome === 'cancelled' ? 'cancelled' : 'blocked', stage: outcome === 'succeeded' ? 'Done' : crew.stage })
      const state = store.getTaskExecution(taskId)
      if (state) store.saveTaskExecution({ ...state, phase: outcome === 'succeeded' ? 'complete' : 'blocked', error: error ?? null })
      broadcast(taskId)
      await finishTask({ taskId, code: outcome === 'succeeded' ? 0 : outcome === 'cancelled' ? null : 1, cancelled: outcome === 'cancelled', ...(error ? { error } : {}) })
    } finally {
      finishing.delete(taskId)
      broadcast(taskId)
    }
  }

  const complete: CrewPatternContext['complete'] = (taskId) => completeWithReview(patternContext, taskId)

  const switchPattern: CrewPatternContext['switchPattern'] = async (taskId, pattern, reason) => {
    const crew = crews.require(taskId)
    const workflow = fillWorkflow(pattern, { ...crew.workflow, auto: false }, fallbackSeat(crew))
    const next = crews.update(taskId, { pattern, workflow, status: 'running', stage: 'Starting' })
    const task = store.updateTask(taskId, { crewPattern: pattern })
    if (task) send('task:updated', task)
    note(taskId, 'done', `Pattern: ${CREW_PATTERN_LABEL[pattern]}`, reason)
    await CREW_PATTERN_RUNNERS[pattern].start(patternContext, next)
  }

  const taskBaseCommit: CrewPatternContext['taskBaseCommit'] = (taskId) => store.getTask(taskId)?.baseCommit
  const task: CrewPatternContext['task'] = (taskId) => store.getTask(taskId)
  const imageCount: CrewPatternContext['imageCount'] = (taskId) => store.taskImages.read(taskId)?.length ?? 0
  const patternContext: CrewPatternContext = {
    crews, spawnWorker, resumeWorker, commitWork, commitWorker, releaseWorker, resetCrewBranch, mergeWorker, concludeMerge, changedFiles, changeContext, workerBaseCommit, mergeCwd,
    runCommand, verdict, result, addResult, workersOf, checkCommand, taskBaseCommit, task, imageCount, fallbackSeat, finish, complete, switchPattern,
    setStage, note, recordEvent
  }

  /** Stops dispatching and asks the user once the crew spends its budget. */
  const enforceBudget = (taskId: string): void => {
    const crew = crews.get(taskId)
    const task = store.getTask(taskId)
    if (!crew?.workflow.budgetUsd || crew.status !== 'running' || (task?.costUsd ?? 0) < crew.workflow.budgetUsd) return
    crews.update(taskId, { status: 'waiting' })
    agentProcesses.cancel(taskId)
    note(taskId, 'question', `The crew reached its $${crew.workflow.budgetUsd.toFixed(2)} budget`, 'Raise the budget or send a follow-up to continue.')
  }

  /** The result a worker's role must submit before its turn counts. */
  const requiredResult = (crew: Crew, worker: CrewWorker): { kind: CrewResultKind; tool: string } | undefined => {
    switch (worker.role) {
      case 'verifier': return { kind: 'verdict', tool: 'anvil_submit_verdict' }
      case 'reviewer': return { kind: 'finding', tool: 'anvil_submit_findings' }
      case 'seat': return { kind: 'proposal', tool: 'anvil_submit_proposal' }
      case 'juror': return { kind: 'vote', tool: 'anvil_cast_vote' }
      case 'orchestrator':
        if (crew.stage === 'Triage') return { kind: 'triage', tool: 'anvil_choose_pattern' }
        if (crew.stage === 'Plan') return { kind: 'lane_plan', tool: 'anvil_define_lanes' }
        if (crew.stage === 'Synthesis') return { kind: 'proposal', tool: 'anvil_submit_proposal' }
        return undefined
      default: return undefined
    }
  }

  const handleWorkerExit = async (info: ExitInfo): Promise<void> => {
    const { taskId, workerId } = info
    if (!workerId) return
    usageBaselines.delete(`${taskId}:${workerId}`)
    usageTurns.delete(`${taskId}:${workerId}`)
    if (!store.getTask(taskId)) {
      if (!agentProcesses.isTaskActive(taskId)) void gitDelivery.releaseWorktree(taskId)
      return
    }
    const crew = crews.get(taskId)
    const worker = crews.worker(taskId, workerId)
    if (!crew || !worker) return
    const status = info.cancelled ? 'cancelled' : info.code === 0 ? 'succeeded' : 'failed'
    if (status === 'failed' && retryWorker(info, crew, worker)) return
    if (status !== 'failed') workerRetries.delete(`${taskId}:${workerId}`)
    const updated = crews.updateWorker(taskId, workerId, { status, endedAt: Date.now(), turns: closeTurns(worker.turns), ...(info.error ? { error: info.error } : {}) })
    recordSystemEvent(taskId, `${workerLabel(updated)} ${status === 'succeeded' ? 'finished' : status}${info.error ? `: ${info.error}` : '.'}`,
      'delivery', status === 'failed' ? 'error' : 'system')
    broadcast(taskId)
    dispatch(taskId)
    const current = crews.require(taskId)
    if (current.status === 'cancelled') {
      if (!agentProcesses.isTaskActive(taskId)) await finish(taskId, 'cancelled')
      return
    }
    if (isRouter(updated)) {
      try {
        await routerFinished(taskId, updated, info)
      } catch (error) {
        recordSystemEvent(taskId, `Could not route your message: ${error instanceof Error ? error.message : String(error)}`, 'delivery', 'error')
      }
      return
    }
    if (current.status !== 'running') return
    if (!info.cancelled && queuedTurns.has(`${taskId}:${workerId}`)) {
      crews.updateWorker(taskId, workerId, { status: 'queued', endedAt: undefined })
      broadcast(taskId)
      dispatch(taskId)
      return
    }
    if (sideTurns.delete(`${taskId}:${workerId}`)) {
      const task = store.getTask(taskId)
      if (status === 'succeeded' && task && updated.role === 'builder' && !ownsCheckout(task, updated)) {
        try {
          await commitWork(taskId)
        } catch (error) {
          recordSystemEvent(taskId, `Could not record ${updated.label}'s changes: ${error instanceof Error ? error.message : String(error)}`, 'delivery', 'error')
        }
      }
      settleIdle(taskId)
      return
    }
    const required = requiredResult(current, updated)
    if (status === 'succeeded' && required && !result(taskId, required.kind, workerId, current.round)) {
      const key = `${taskId}:${workerId}:${current.round}:${required.kind}`
      if (updated.sessionId && !reminded.has(key)) {
        reminded.add(key)
        resumeWorker(taskId, workerId, `You ended your turn without calling ${required.tool}. Call it now as your role requires, then end your turn.`)
        return
      }
      note(taskId, 'question', `${updated.label} ended without calling ${required.tool}`, 'Anvil continued without its result.', workerId)
    }
    try {
      if (current.stage === 'Triage') await triageWorkerFinished(patternContext, current, updated, info)
      else if (current.stage === 'Review' || current.stage === 'Review fix') await reviewWorkerFinished(patternContext, current, updated, info)
      else if (current.stage === 'Follow-up' && updated.role === 'builder') await followupFinished(current, info)
      else await CREW_PATTERN_RUNNERS[current.pattern].onWorkerFinished(patternContext, current, updated, info)
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      recordSystemEvent(taskId, `Crew stopped: ${message}`, 'delivery', 'error')
      await finish(taskId, 'failed', message)
    }
  }

  const retryWorker = (info: ExitInfo, crew: Crew, worker: CrewWorker): boolean => {
    const retry = info.result?.retry
    const { taskId } = crew
    if (closing || !retry || !worker.sessionId || crew.status !== 'running' || isRouter(worker) ||
      queuedTurns.has(`${taskId}:${worker.id}`)) return false
    const key = `${taskId}:${worker.id}`
    const attempt = (workerRetries.get(key)?.attempt ?? journal?.latest(taskId, worker.id)?.attempt ?? 0) + 1
    if (attempt > MAX_RECOVERY_ATTEMPTS) {
      workerRetries.delete(key)
      journal?.retryExhausted(taskId, worker.id)
      recordSystemEvent(taskId, `${workerLabel(worker)}: automatic recovery exhausted.`, 'delivery', 'error')
      return false
    }
    const delay = retryDelay(attempt, retry)
    const pending: { attempt: number; timer?: ReturnType<typeof setTimeout> } = { attempt }
    workerRetries.set(key, pending)
    crews.updateWorker(taskId, worker.id, { status: 'queued', endedAt: undefined, turns: closeTurns(worker.turns), ...(info.error ? { error: info.error } : {}) })
    journal?.scheduleRetry(taskId, worker.id, attempt, Date.now() + delay)
    pending.timer = setTimeout(() => {
      pending.timer = undefined
      if (workerRetries.get(key) !== pending || closing) return
      const current = crews.worker(taskId, worker.id)
      if (crews.get(taskId)?.status !== 'running' || current?.status !== 'queued' || current.sessionId !== worker.sessionId) return
      recordSystemEvent(taskId, `Resuming ${workerLabel(current)}'s saved session, attempt ${attempt}/${MAX_RECOVERY_ATTEMPTS}.`)
      resumeWorker(taskId, worker.id, 'Continue after the connection failure. Preserve completed work and finish your assignment.')
    }, delay)
    pending.timer.unref()
    recordSystemEvent(taskId, `${workerLabel(worker)}: temporary agent failure. Retrying in ${Math.ceil(delay / 1000)}s, attempt ${attempt}/${MAX_RECOVERY_ATTEMPTS}: ${info.error ?? 'Connection failed.'}`)
    broadcast(taskId)
    return true
  }

  const resumeInterrupted: CrewEngine['resumeInterrupted'] = (taskId, workerIds, prompt) => {
    const task = store.getTask(taskId)
    const crew = crews.get(taskId)
    if (!task || !crew) throw new Error('Crew not found')
    if (crew.status !== 'blocked') throw new Error('The crew is not waiting to resume')
    const interrupted = new Set(workerIds)
    const workers = crews.workers(taskId).filter((worker) => !isRouter(worker) &&
      (interrupted.has(worker.id) || (worker.status === 'blocked' && worker.error === CREW_WORKER_RESTART_ERROR)))
    if (!workers.some((worker) => interrupted.has(worker.id))) throw new Error('No interrupted crew worker can be resumed')
    reopen(task, crew)
    for (const worker of workers) {
      if (worker.sessionId) resumeWorker(taskId, worker.id, prompt)
      else queueTurn(taskId, worker, initialPrompt(task, crews.require(taskId), worker), false)
    }
    broadcast(taskId)
    publishTask(taskId)
  }

  const followupFinished = async (crew: Crew, exit: ExitInfo): Promise<void> => {
    if (exit.cancelled) return
    if (exit.code !== 0) {
      await finish(crew.taskId, 'failed', exit.error ?? 'The follow-up builder stopped before finishing.')
      return
    }
    await commitWork(crew.taskId)
    await complete(crew.taskId)
  }

  agentProcesses.on('worker-exit', (info: ExitInfo) => {
    void handleWorkerExit(info).catch((error) => console.warn('Could not finish a crew worker turn:', error))
  })
  agentProcesses.on('worker-session', (info: SessionInfo) => {
    if (!info.workerId || !store.getTask(info.taskId) || !crews.worker(info.taskId, info.workerId)) return
    crews.updateWorker(info.taskId, info.workerId, { sessionId: info.sessionId })
    broadcast(info.taskId)
  })
  agentProcesses.on('worker-context', (info: WorkerContextInfo) => {
    if (!store.getTask(info.taskId) || !crews.worker(info.taskId, info.workerId)) return
    crews.updateWorker(info.taskId, info.workerId, { contextUsed: info.contextUsed, contextSize: info.contextSize })
    broadcast(info.taskId)
  })
  agentProcesses.on('worker-usage', (info: UsageInfo) => {
    const { taskId, workerId, ...usage } = info
    if (!workerId || !store.getTask(taskId)) return
    const worker = crews.worker(taskId, workerId)
    if (!worker) return
    const key = `${taskId}:${workerId}`
    const baseline = usageBaselines.get(key) ?? worker
    usageBaselines.set(key, { inputTokens: baseline.inputTokens, outputTokens: baseline.outputTokens, cachedTokens: baseline.cachedTokens, totalTokens: baseline.totalTokens, costUsd: baseline.costUsd })
    const turn = usageTurns.get(key) ?? { id: randomUUID(), startedAt: Date.now() }
    usageTurns.set(key, turn)
    store.saveTurnUsage({ ...turn, taskId, workerId, agentId: worker.agentId, model: worker.model ?? null, updatedAt: Date.now(), ...usage })
    crews.updateWorker(taskId, workerId, {
      inputTokens: baseline.inputTokens + usage.inputTokens,
      outputTokens: baseline.outputTokens + usage.outputTokens,
      cachedTokens: baseline.cachedTokens + usage.cachedTokens,
      totalTokens: baseline.totalTokens + usage.totalTokens,
      costUsd: usage.costUsd === null ? baseline.costUsd : (baseline.costUsd ?? 0) + usage.costUsd
    })
    store.updateTask(taskId, crewTotals(crews.workers(taskId)))
    publishTask(taskId)
    broadcast(taskId)
    enforceBudget(taskId)
  })

  const failPreparation = (taskId: string, error: unknown): void => {
    const message = error instanceof Error ? error.message : String(error)
    if (!store.getTask(taskId)) return
    const failed = store.updateTask(taskId, {
      status: 'pending', endedAt: Date.now(), error: message, deliveryStatus: 'failed', deliveryError: message
    })
    if (crews.get(taskId)) crews.update(taskId, { status: 'failed' })
    const state = store.getTaskExecution(taskId)
    if (state) store.saveTaskExecution({ ...state, phase: 'blocked', error: message })
    recordSystemEvent(taskId, `Could not start crew: ${message}`, 'delivery', 'error')
    if (failed) send('task:updated', failed)
    broadcast(taskId)
  }

  const prepare = async (taskId: string): Promise<void> => {
    const task = store.getTask(taskId)
    if (!task) return
    const requireRunning = (): void => {
      const current = store.getTask(taskId)
      if (!current || current.status !== 'running') throw new Error('Task stopped during preparation')
    }
    try {
      const project = projectFor(task)
      if (!project) throw new Error('Crews need a project')
      if (isLocalTask(task)) {
        if (!(await gitDelivery.status(project.path)).isRepository) throw new Error('Crews need a Git repository')
        requireRunning()
        const baseCommit = await gitDelivery.snapshotCheckout(project.path, taskId)
        const updated = store.updateTask(taskId, { cwd: project.path, deliveryStatus: 'unavailable', baseCommit })
        if (updated) send('task:updated', updated)
        recordSystemEvent(taskId, `Crew checkout: ${project.path} (local checkout)\nStarting snapshot: ${baseCommit}\nSnapshots record uncommitted and untracked files that Git does not ignore, and crew branches named anvil-tmp/${taskId}-* build on them. Do not push those branches.`)
        requireRunning()
        setStage(taskId, 'Starting')
        startOpening(taskId)
        return
      }
      const base = task.startBase ? await gitDelivery.resolveWorktreeBase(project.path, task.startBase) : undefined
      const prepared = await gitDelivery.prepareBranch(project.path, taskId, requireRunning, base)
      const updated = store.updateTask(taskId, {
        cwd: prepared.cwd, deliveryStatus: 'working', baseBranch: prepared.baseBranch,
        branchName: prepared.branchName, baseCommit: prepared.baseCommit
      })
      if (updated) send('task:updated', updated)
      recordSystemEvent(taskId, `Crew checkout: ${prepared.cwd}\nBranch: ${prepared.branchName}\nStarting commit: ${prepared.baseCommit}`)
      setStage(taskId, 'Setup')
      mainSetup.set(taskId, await installDependencies(project, prepared.cwd, recordSetup(taskId)))
      requireRunning()
      setStage(taskId, 'Starting')
      startOpening(taskId)
    } catch (error) {
      failPreparation(taskId, error)
    }
  }

  const start: CrewEngine['start'] = (task, input, userRequest) => {
    validateCrewStart(input)
    store.saveTaskExecution({
      taskId: task.id, projectPath: task.cwd, parentIssueId: '', phase: 'working', issueIds: [],
      currentIssueId: null, error: null,
      ...(store.taskImages.read(task.id)?.length ? { hasImages: true } : {}),
      ...(store.taskAttachments.read(task.id)?.length ? { hasAttachments: true } : {})
    })
    const pattern = input.pattern === 'auto' ? undefined : input.pattern
    const auto = !pattern
    crews.create({
      taskId: task.id, pattern: pattern ?? 'single', workflow: { ...input.workflow, auto }, stage: 'Preparing', round: 0,
      status: 'running', userRequest
    })
    broadcast(task.id)
    void prepare(task.id)
  }

  /** Reopens a finished or blocked crew so a routed message can resume its workers. */
  const reopen = (task: Task, crew: Crew): void => {
    if (crew.status === 'running') return
    crews.update(task.id, { status: 'running' })
    const state = store.getTaskExecution(task.id)
    if (state) store.saveTaskExecution({ ...state, phase: 'working', error: null })
    const reopened = store.updateTask(task.id, { status: 'running', deliveryStatus: isLocalTask(task) ? 'unavailable' : 'working', error: undefined, deliveryError: undefined, endedAt: undefined })
    if (reopened) send('task:updated', reopened)
  }

  const deliver = async (taskId: string, worker: CrewWorker, message: CrewMessage, routeBrief?: string): Promise<void> => {
    const brief = JUDGE_ROLES.has(worker.role) ? undefined : routeBrief
    const prompt = crewFollowupPrompt(message, brief)
    if (agentProcesses.isRunning(taskId, worker.id)) {
      const agent = getAgent(worker.agentId)
      if (agent?.supportsSteering && worker.sessionId) {
        await agentProcesses.steer({ taskId, workerId: worker.id, sessionId: worker.sessionId, message: prompt })
        return
      }
      queuedTurns.set(`${taskId}:${worker.id}`, { prompt, resume: true })
      return
    }
    if (!worker.sessionId) {
      const task = store.getTask(taskId)!
      queueTurn(taskId, worker, initialPrompt(task, crews.require(taskId), worker, brief), false)
      return
    }
    queueTurn(taskId, worker, prompt, true)
  }

  const isRouter = (worker: CrewWorker): boolean => worker.assignment.duty === 'route'

  /** Whether the crew has started its pattern, rather than only its orchestrator answering the user. */
  const crewStarted = (taskId: string): boolean => crews.workers(taskId).some((worker) => !isRouter(worker))

  const crewStartLines = (crew: Crew): string[] => crew.workflow.auto
    ? ['The user chose Auto: when you hand the request to the crew with start_crew, you also choose how many agents work on it and how.', ...routerTriageLines(patternContext, crew)]
    : [`The user chose the pattern: ${CREW_PATTERN_LABEL[crew.pattern]}.`, `Handing the request to the crew starts ${PATTERN_OPENING[crew.pattern]}.`]

  /** Whether a user message can still reach this worker: it is running, or its session can be resumed in the crew worktree. */
  const canReceive = (task: Task, worker: CrewWorker): boolean =>
    !isRouter(worker) && (agentProcesses.isRunning(task.id, worker.id) || worker.status === 'queued' || (Boolean(worker.sessionId) && !ownsCheckout(task, worker)))

  /** Remembers how a stopped crew looked, so a message the orchestrator answers itself leaves it as it was. */
  const holdIdle = (task: Task, crew: Crew): void => {
    if (crew.status === 'running' || idleStates.has(task.id)) return
    const execution = store.getTaskExecution(task.id)
    idleStates.set(task.id, {
      status: crew.status,
      stage: crew.stage,
      task: { status: task.status, deliveryStatus: task.deliveryStatus, error: task.error, deliveryError: task.deliveryError, endedAt: task.endedAt },
      ...(execution ? { execution: { phase: execution.phase, error: execution.error } } : {})
    })
  }

  const restoreIdle = (taskId: string): void => {
    const held = idleStates.get(taskId)
    if (!held) return
    idleStates.delete(taskId)
    crews.update(taskId, { status: held.status, stage: held.stage })
    const execution = store.getTaskExecution(taskId)
    if (execution && held.execution) store.saveTaskExecution({ ...execution, ...held.execution })
    const restored = store.updateTask(taskId, held.task)
    if (restored) send('task:updated', restored)
    broadcast(taskId)
  }

  /** Puts a held crew back once routing started no work and nothing is running. */
  const settleIdle = (taskId: string): void => {
    if (!idleStates.has(taskId) || pendingRoutes.get(taskId)?.length || agentProcesses.isTaskActive(taskId)) return
    if (crews.workers(taskId).some((worker) => worker.status === 'queued' || worker.status === 'running')) return
    restoreIdle(taskId)
  }

  const crewState = (task: Task, crew: Crew, idle: boolean): string[] => {
    const items = crews.items(task.id)
    const entries = crews.workers(task.id).map((worker, index) => {
      const agent = getAgent(worker.agentId)
      const report = [...items].reverse().find((item) => item.workerId === worker.id && (item.kind === 'done' || item.kind === 'in_progress'))
      const line = [
        `- agent-${index + 1}: ${worker.label}`,
        `role ${worker.role}${worker.lens ? ` (${worker.lens})` : ''}`,
        `${agent?.label ?? worker.agentId}${worker.model ? ` ${worker.model}` : ''}`,
        agentProcesses.isRunning(task.id, worker.id) ? 'working now' : WORKER_STATE[worker.status],
        ...(worker.assignment.scope?.length ? [`owns ${worker.assignment.scope.join(', ')}`] : []),
        ...(report ? [`last report: ${report.title.slice(0, 200)}`] : [])
      ].join(' · ')
      return { worker, line }
    }).filter(({ worker }) => !isRouter(worker))
    if (!entries.length) {
      return [
        ...crewStartLines(crew),
        'The crew has not started: you answered the user so far and no other agent has run.',
        'Use start_crew to hand the user\'s request and their later messages to the crew, or answer the user yourself.'
      ]
    }
    const open = entries.filter(({ worker }) => canReceive(task, worker))
    const closed = entries.filter(({ worker }) => !canReceive(task, worker))
    return [
      `Pattern: ${CREW_PATTERN_LABEL[crew.pattern]}. Stage: ${idleStates.get(task.id)?.stage ?? crew.stage}.`,
      idle ? 'The crew is idle: its last run has ended and nothing is running.' : 'The crew is working now.',
      '',
      'Agents that can receive the message:',
      ...(open.length ? open.map((entry) => entry.line) : ['- none']),
      ...(closed.length ? ['', 'Agents that cannot receive it (their part is finished and their checkout is gone):', ...closed.map((entry) => entry.line)] : []),
      '',
      idle ? 'You may also start a new builder, or answer the user yourself.' : 'The crew is working, so a new builder cannot start now. Deliver to an agent above, or answer the user yourself.'
    ]
  }

  const ensureRouter = (task: Task, crew: Crew): CrewWorker => {
    const existing = crews.workers(task.id).find(isRouter)
    if (existing) return existing
    const seat = crew.workflow.roles.orchestrator?.[0] ?? fallbackSeat(crew)
    return crews.addWorker({
      taskId: task.id, role: 'orchestrator', label: 'Orchestrator', agentId: seat.agentId,
      ...(seat.model ? { model: seat.model } : {}),
      ...(seat.reasoningEffort ? { reasoningEffort: seat.reasoningEffort } : {}),
      status: 'queued', assignment: { quotes: [], round: crew.round, duty: 'route' }, cwd: task.cwd
    })
  }

  /** Gives the user's first request to the orchestrator, which hands it to the pattern the user picked or answers it. */
  const startOpening = (taskId: string): void => {
    const task = store.getTask(taskId)
    if (!task) return
    const crew = setStage(taskId, 'Handoff')
    openings.add(taskId)
    const context = userContext(task, crew)
    const prompt = crewOpeningPrompt({
      userRequest: crew.userRequest,
      state: [
        ...crewStartLines(crew),
        'No agent has started yet. Hand the request to the crew, or answer the user yourself when it needs no change to the code.'
      ],
      skill: routeSkill(crew)
    })
    crews.setRouterTurns(taskId, 1)
    runTurn(taskId, ensureRouter(task, crew), context ? `${prompt}\n\n## Context the user attached\n${context}` : prompt, false)
  }

  const routeSkill = (crew: Crew): string => crewSkill('orchestrator', { task: crew.workflow.auto ? 'route-triage' : 'route' })

  /** In Auto, the orchestrator triages in the same call that starts the crew, so no separate triage session runs. */
  const routerTriage = (crew: Crew, args: Record<string, unknown>): TriageChoice | undefined => {
    if (!crew.workflow.auto) return undefined
    if (args.pattern === undefined) throw new Error('The user chose Auto: call anvil_route again with start_crew and also set complexity, pattern, reviewers, reasons and quotes, as your role describes.')
    return parseTriage(args, [crew.userRequest, ...crews.messages(crew.taskId).map((message) => message.text)])
  }

  const startPattern = async (taskId: string, triage?: { choice: TriageChoice; workerId: string }): Promise<void> => {
    try {
      const crew = setStage(taskId, 'Starting')
      if (crew.workflow.auto && triage) {
        const next = setStage(taskId, 'Triage', crew.round + 1)
        await applyTriage(patternContext, next, recordTriage(patternContext, next, triage.workerId, triage.choice, store.getTask(taskId)))
      } else if (crew.workflow.auto) await startTriage(patternContext, crew)
      else await CREW_PATTERN_RUNNERS[crew.pattern].start(patternContext, crew)
    } catch (error) {
      failPreparation(taskId, error)
    }
  }

  const answerUser = (router: CrewWorker, question: string, reply: string): void => {
    const item = crews.addItem(router.taskId, { workerId: router.id, kind: 'answer', title: question.trim().split('\n')[0].slice(0, 160) })
    crews.updateItem(router.taskId, item.id, { reply, resolvedAt: Date.now() })
    recordSystemEvent(router.taskId, `Orchestrator:\n${reply}`)
  }

  const applyOpening = async (router: CrewWorker, args: Record<string, unknown>): Promise<unknown> => {
    const taskId = router.taskId
    const choice = parseRoute(args)
    if (choice.action !== 'start_crew' && choice.action !== 'answer') throw new Error('This is the user\'s first request and no agent has started. Use start_crew to hand it to the crew, or answer it yourself.')
    const triage = choice.action === 'start_crew' ? routerTriage(crews.require(taskId), args) : undefined
    openings.delete(taskId)
    if (choice.action === 'answer') {
      answerUser(router, crews.require(taskId).userRequest, choice.reply!)
      openingAnswers.add(taskId)
      note(taskId, 'done', 'The orchestrator answered without starting the crew', choice.reason, router.id)
    } else {
      if (choice.brief) crews.setBrief(taskId, choice.brief)
      note(taskId, 'done', 'The orchestrator handed your request to the crew', choice.reason, router.id)
      recordSystemEvent(taskId, `Orchestrator handed your request to the crew: ${choice.reason}`)
      await startPattern(taskId, triage && { choice: triage, workerId: router.id })
    }
    broadcast(taskId)
    return { ok: true, next: 'End your turn now.' }
  }

  /** The orchestrator's answer to the first request, which is kept as a checklist item rather than on a message route. */
  const requestReply = (taskId: string, router: CrewWorker, first: CrewMessage | undefined): string | undefined =>
    crews.items(taskId).find((item) => item.kind === 'answer' && item.workerId === router.id && !item.groupId && item.reply &&
      (!first || item.createdAt < first.createdAt))?.reply

  /** Hands the oldest unrouted message to the orchestrator. It runs outside the parallel limit so steering never waits behind builders. */
  const startRouting = (taskId: string): void => {
    const queue = pendingRoutes.get(taskId)
    const pending = queue?.[0]
    const task = store.getTask(taskId)
    const crew = crews.get(taskId)
    if (!queue || !pending || !task || !crew) return
    const messages = crews.messages(taskId)
    const position = messages.findIndex((entry) => entry.id === pending.messageId)
    if (position < 0) {
      queue.shift()
      startRouting(taskId)
      return
    }
    const router = ensureRouter(task, crew)
    if (agentProcesses.isRunning(taskId, router.id)) return
    pending.started = true
    const state = crewState(task, crew, idleStates.has(taskId))
    const turns = crews.routerTurns(taskId)
    const session = orchestratorSession(router, turns)
    if (session === 'resume') {
      crews.setRouterTurns(taskId, turns + 1)
      runTurn(taskId, router, crewRoutePrompt({ message: messages[position], state }), true)
      return
    }
    const fresh = session === 'refresh' ? crews.updateWorker(taskId, router.id, { sessionId: undefined, contextUsed: null, contextSize: null }) : router
    if (session === 'refresh') recordSystemEvent(taskId, ORCHESTRATOR_CONTEXT_REFRESHED)
    crews.setRouterTurns(taskId, 1)
    const labels = Object.fromEntries(crews.workers(taskId).map((worker, index) => [worker.id, `${worker.label} (agent-${index + 1})`]))
    const prompt = orchestratorBriefing({
      skill: routeSkill(crew), userRequest: crew.userRequest, requestReply: requestReply(taskId, fresh, messages[0]), attached: userContext(task, crew), notes: crew.notes,
      earlier: messages.slice(0, position), message: messages[position], state, labels
    })
    runTurn(taskId, fresh, prompt, false)
  }

  /** Anvil's fixed route, used before the crew has a checkout and whenever the orchestrator does not decide. */
  const routeByRule = async (taskId: string, saved: CrewMessage, idle: boolean): Promise<string[]> => {
    const task = store.getTask(taskId)!
    const crew = crews.require(taskId)
    const workers = crews.workers(taskId).filter((worker) => !isRouter(worker))
    const runner = CREW_PATTERN_RUNNERS[crew.pattern]
    idleStates.delete(taskId)
    if (idle) runner.onUserMessage?.(patternContext, crew)
    const recipients = (runner.recipients?.(crew, workers) ?? workers.filter((worker) => worker.role !== 'orchestrator'))
      .filter((worker) => !ownsCheckout(task, worker))
    if (recipients.length) {
      for (const worker of recipients) await deliver(taskId, worker, saved)
      return recipients.map((worker) => worker.id)
    }
    if (idle) {
      const next = setStage(taskId, 'Follow-up', crews.require(taskId).round + 1)
      return [(await spawnWorker(taskId, { role: 'builder', label: `Follow-up builder · round ${next.round}`, seat: fallbackSeat(next) })).id]
    }
    const running = workers.filter((entry) => entry.status === 'running')
    for (const worker of running) await deliver(taskId, worker, saved)
    return running.map((worker) => worker.id)
  }

  /** Carries out the orchestrator's choice. The user's words are delivered by Anvil, never by the orchestrator. */
  const applyRoute = async (router: CrewWorker, args: Record<string, unknown>): Promise<unknown> => {
    const taskId = router.taskId
    if (!isRouter(router)) throw new Error('Only the orchestrator that receives user messages can route them')
    if (openings.has(taskId)) return applyOpening(router, args)
    const queue = pendingRoutes.get(taskId)
    const pending = queue?.[0]
    const task = store.getTask(taskId)
    const message = pending?.started ? crews.messages(taskId).find((entry) => entry.id === pending.messageId) : undefined
    if (!queue || !task || !message) throw new Error('No message is waiting to be routed')
    if (finishing.has(taskId) || task.deliveryStatus === 'finalizing') throw new Error('The crew is finishing its last run. Call anvil_route again in a few seconds.')
    const choice = parseRoute(args)
    const crew = crews.require(taskId)
    if (!crewStarted(taskId)) {
      if (choice.action === 'deliver' || choice.action === 'start_builder') throw new Error('The crew has not started yet. Use start_crew to hand it the request, or answer it yourself.')
      if (choice.action === 'start_crew') {
        const triage = routerTriage(crew, args)
        queue.shift()
        idleStates.delete(taskId)
        reopen(task, crew)
        if (choice.brief) crews.setBrief(taskId, choice.brief)
        crews.routeMessage(taskId, message.id, { action: 'start', workerIds: [], reason: choice.reason, ...(choice.brief ? { brief: choice.brief } : {}) })
        note(taskId, 'done', 'The orchestrator handed your request to the crew', choice.reason, router.id)
        recordSystemEvent(taskId, `Orchestrator handed your request to the crew: ${choice.reason}`)
        await startPattern(taskId, triage && { choice: triage, workerId: router.id })
        broadcast(taskId)
        return { ok: true, next: 'End your turn now.' }
      }
    }
    if (choice.action === 'start_crew') throw new Error('The crew has already started. Deliver the message, start a builder, or answer it yourself.')
    const stopped = crew.status !== 'running'
    const idle = stopped || idleStates.has(taskId)
    const workers = crews.workers(taskId)
    const recipients = choice.action === 'deliver' ? choice.recipients.map((handle) => {
      const worker = workers[Number(/^agent-(\d+)$/.exec(handle)?.[1]) - 1] as CrewWorker | undefined
      if (!worker || !canReceive(task, worker)) throw new Error(`${handle} cannot receive the message. Choose from the agents Anvil listed as able to receive it.`)
      return worker
    }) : []
    const judge = choice.brief ? recipients.find((worker) => JUDGE_ROLES.has(worker.role)) : undefined
    if (judge) throw new Error(`${choice.recipients[recipients.indexOf(judge)]} is a ${judge.role}: it judges the work against the user's words, so it never gets a brief. Leave the brief out, or deliver only to agents that build.`)
    if (choice.action === 'start_builder' && !idle) throw new Error('The crew is working, so a new builder cannot start now. Deliver the message to a working agent, or answer it yourself.')
    queue.shift()
    let workerIds = recipients.map((worker) => worker.id)
    if (choice.action === 'answer') {
      answerUser(router, message.text, choice.reply!)
    } else if (idle && !choice.pipeline) {
      if (stopped) {
        holdIdle(task, crew)
        reopen(task, crew)
      }
      setStage(taskId, 'Errand')
      if (choice.action === 'start_builder') {
        const current = crews.require(taskId)
        const worker = await spawnWorker(taskId, { role: 'builder', label: `Errand builder · round ${current.round}`, seat: fallbackSeat(current), brief: choice.brief, ownBriefOnly: true })
        sideTurns.add(`${taskId}:${worker.id}`)
        workerIds = [worker.id]
      } else {
        for (const worker of recipients) {
          if (!agentProcesses.isRunning(taskId, worker.id) && worker.status !== 'queued') sideTurns.add(`${taskId}:${worker.id}`)
          await deliver(taskId, worker, message, choice.brief)
        }
      }
      const names = crews.workers(taskId).filter((worker) => workerIds.includes(worker.id)).map((worker) => worker.label).join(', ')
      recordSystemEvent(taskId, `Orchestrator sent your message to ${names} without rerunning the crew's checks: ${choice.reason}`)
    } else {
      if (stopped) reopen(task, crew)
      if (choice.action === 'start_builder') {
        idleStates.delete(taskId)
        const next = setStage(taskId, 'Follow-up', crews.require(taskId).round + 1)
        workerIds = [(await spawnWorker(taskId, { role: 'builder', label: `Follow-up builder · round ${next.round}`, seat: fallbackSeat(next), brief: choice.brief, ownBriefOnly: true })).id]
      } else {
        const builds = (worker: CrewWorker): boolean => worker.role === 'builder' && !ownsCheckout(task, worker)
        if (idle && recipients.some(builds)) {
          idleStates.delete(taskId)
          const runner = CREW_PATTERN_RUNNERS[crew.pattern]
          if (runner.onUserMessage) runner.onUserMessage(patternContext, crews.require(taskId))
          else setStage(taskId, 'Follow-up', crews.require(taskId).round + 1)
        }
        for (const worker of recipients) {
          if (!builds(worker) && !agentProcesses.isRunning(taskId, worker.id) && worker.status !== 'queued') sideTurns.add(`${taskId}:${worker.id}`)
          await deliver(taskId, worker, message, choice.brief)
        }
      }
      const names = crews.workers(taskId).filter((worker) => workerIds.includes(worker.id)).map((worker) => worker.label).join(', ')
      recordSystemEvent(taskId, `Orchestrator sent your message to ${names}: ${choice.reason}`)
    }
    crews.routeMessage(taskId, message.id, {
      action: choice.action === 'start_builder' ? 'start' : choice.action, workerIds, reason: choice.reason, ...(choice.reply ? { reply: choice.reply } : {}), ...(choice.brief ? { brief: choice.brief } : {})
    })
    broadcast(taskId)
    return { ok: true, next: 'End your turn now.' }
  }

  const routerFinished = async (taskId: string, router: CrewWorker, info: ExitInfo): Promise<void> => {
    const queue = pendingRoutes.get(taskId) ?? []
    if (info.cancelled) {
      pendingRoutes.delete(taskId)
      openings.delete(taskId)
      settleIdle(taskId)
      return
    }
    if (openings.has(taskId)) {
      const key = `${taskId}:opening`
      if (info.code === 0 && router.sessionId && !reminded.has(key)) {
        reminded.add(key)
        runTurn(taskId, router, 'You ended your turn without calling anvil_route. Call it now with start_crew or answer, then end your turn.', true)
        return
      }
      openings.delete(taskId)
      recordSystemEvent(taskId, `The orchestrator did not hand off your request${info.error ? ` (${info.error})` : ''}, so Anvil started the crew itself.`, 'delivery', 'error')
      await startPattern(taskId)
      return
    }
    if (openingAnswers.delete(taskId)) {
      await finish(taskId, 'succeeded')
      return
    }
    const pending = queue[0]
    if (pending?.started) {
      if (info.code === 0 && router.sessionId && !pending.reminded) {
        pending.reminded = true
        runTurn(taskId, router, 'You ended your turn without calling anvil_route. Call it now for the user\'s latest message, then end your turn.', true)
        return
      }
      queue.shift()
      const message = crews.messages(taskId).find((entry) => entry.id === pending.messageId)
      const task = store.getTask(taskId)
      if (message && task) {
        const crew = crews.require(taskId)
        const idle = crew.status !== 'running' || idleStates.has(taskId)
        if (!crewStarted(taskId)) {
          idleStates.delete(taskId)
          reopen(task, crew)
          const reason = `The orchestrator did not choose${info.error ? ` (${info.error})` : ''}, so Anvil started the crew.`
          crews.routeMessage(taskId, message.id, { action: 'default', workerIds: [], reason })
          recordSystemEvent(taskId, reason, 'delivery', 'error')
          await startPattern(taskId)
          return
        }
        reopen(task, crew)
        const workerIds = await routeByRule(taskId, message, idle)
        const reason = `The orchestrator did not choose${info.error ? ` (${info.error})` : ''}, so Anvil used its default route.`
        crews.routeMessage(taskId, message.id, { action: 'default', workerIds, reason })
        recordSystemEvent(taskId, reason, 'delivery', 'error')
      }
    }
    broadcast(taskId)
    if (queue.length) startRouting(taskId)
    else settleIdle(taskId)
  }

  const message: CrewEngine['message'] = async ({ taskId, text, targets = [] }) => {
    const task = store.getTask(taskId)
    if (!task) throw new Error('Task not found')
    if (isTaskSettled(task)) throw new Error('This task is archived and cannot receive new instructions')
    const crew = crews.require(taskId)
    const workers = crews.workers(taskId)
    for (const target of targets) if (!workers.some((worker) => worker.id === target)) throw new Error('Unknown crew worker')
    if (finishing.has(taskId) || task.deliveryStatus === 'finalizing') throw new Error('The crew is finishing. Wait and try again.')
    if (crew.stage === 'Confirm') throw new Error('Accept or change the triage choice in the Crew panel first.')
    const saved = crews.addMessage(taskId, text, targets)
    recordSystemEvent(taskId, `You${targets.length ? ` (to ${targets.map((id) => workers.find((worker) => worker.id === id)!.label).join(', ')})` : ''}:\n${text}`)
    const idle = crew.status !== 'running' || idleStates.has(taskId)
    if (targets.length) {
      idleStates.delete(taskId)
      if (idle) CREW_PATTERN_RUNNERS[crew.pattern].onUserMessage?.(patternContext, crew)
      reopen(task, crew)
      for (const worker of workers.filter((entry) => targets.includes(entry.id))) await deliver(taskId, worker, saved)
    } else if (!task.cwd) {
      reopen(task, crew)
      await routeByRule(taskId, saved, idle)
    } else {
      holdIdle(task, crew)
      reopen(task, crew)
      if (crew.status !== 'running') setStage(taskId, 'Routing')
      pendingRoutes.set(taskId, [...(pendingRoutes.get(taskId) ?? []), { messageId: saved.id }])
      startRouting(taskId)
    }
    broadcast(taskId)
    return saved
  }

  const answer: CrewEngine['answer'] = async (input) => {
    const { taskId } = input
    const requested = 'answers' in input ? input.answers : [{ itemId: input.itemId, reply: input.reply }]
    const items = crews.items(taskId)
    const resolved = requested.map((entry) => {
      const item = items.find((candidate) => candidate.id === entry.itemId)
      if (!item) throw new Error('Checklist item not found')
      if (item.kind !== 'question') throw new Error('Only questions can be answered')
      return { item, ...questionReply(item, entry) }
    })
    if (new Set(resolved.map(({ item }) => item.id)).size !== resolved.length) throw new Error('Answer each question once')
    const now = Date.now()
    for (const { item, reply, custom } of resolved) crews.updateItem(taskId, item.id, { kind: 'answer', reply, custom, resolvedAt: now })
    const after = crews.items(taskId)
    const deliveries = new Map<string, CrewItem[]>()
    for (const { item } of resolved) {
      if (!item.workerId) continue
      const group = item.groupId ? after.filter((entry) => entry.groupId === item.groupId) : after.filter((entry) => entry.id === item.id)
      if (group.some((entry) => entry.kind === 'question')) continue
      deliveries.set(item.groupId ?? item.id, group)
    }
    if (!deliveries.size) {
      broadcast(taskId)
      return
    }
    for (const group of deliveries.values()) await message({ taskId, text: formatAnswers(group), targets: [group[0].workerId!] })
  }

  const choose: CrewEngine['choose'] = async ({ taskId, pattern }) => {
    const task = store.getTask(taskId)
    if (!task) throw new Error('Task not found')
    if (isTaskSettled(task)) throw new Error('This task is archived')
    const crew = crews.require(taskId)
    const confirming = crew.stage === 'Confirm'
    if (!confirming && (crew.status === 'running' || agentProcesses.isTaskActive(taskId))) throw new Error('Stop the crew before switching patterns')
    for (const item of crews.items(taskId)) {
      if (item.kind === 'question' && !item.workerId && !item.resolvedAt) crews.updateItem(taskId, item.id, { kind: 'answer', reply: `Chose ${CREW_PATTERN_LABEL[pattern]}`, resolvedAt: Date.now() })
    }
    reopen(task, crew)
    await switchPattern(taskId, pattern, confirming ? 'Accepted by you after triage.' : 'Chosen by you.')
  }

  const pick: CrewEngine['pick'] = async ({ taskId, workerId }) => {
    const crew = crews.require(taskId)
    if (crew.status === 'running' || agentProcesses.isTaskActive(taskId)) throw new Error('Wait for the crew to stop before picking another candidate')
    const { pickCandidate } = await import('./patterns/best-of-n')
    await pickCandidate(patternContext, taskId, workerId)
    publishTask(taskId)
  }

  const markIssues = (taskId: string, issues: CrewIssue[], state: CrewFindingState | undefined): void => {
    const results = new Map(crews.results(taskId).map((entry) => [entry.id, entry]))
    for (const ref of issues.flatMap((issue) => issue.refs)) {
      const entry = results.get(ref.resultId)
      const payload = entry?.payload as { findings?: CrewFinding[] } | undefined
      if (!entry || !payload?.findings?.[ref.index]) continue
      const { state: _previous, ...finding } = payload.findings[ref.index]
      const findings = payload.findings.map((current, index) => index === ref.index ? { ...finding, ...(state ? { state } : {}) } : current)
      entry.payload = { ...payload, findings }
      crews.updateResult(taskId, entry.id, entry.payload)
    }
  }

  const resolve: CrewEngine['resolve'] = async ({ taskId, keys, state }) => {
    crews.require(taskId)
    const chosen = crewIssues(crews.results(taskId)).filter((issue) => keys.includes(issue.key) && issue.state !== 'sent')
    markIssues(taskId, chosen, state === 'dismissed' ? 'dismissed' : undefined)
    broadcast(taskId)
  }

  const fix: CrewEngine['fix'] = async ({ taskId, keys }) => {
    const task = store.getTask(taskId)
    if (!task) throw new Error('Task not found')
    if (isTaskSettled(task)) throw new Error('This task is archived')
    const crew = crews.require(taskId)
    if (crew.status === 'running' || agentProcesses.isTaskActive(taskId)) throw new Error('Wait for the crew to stop before sending issues to the builder')
    if (finishing.has(taskId) || task.deliveryStatus === 'finalizing') throw new Error('The crew is finishing. Wait and try again.')
    const chosen = crewIssues(crews.results(taskId)).filter((issue) => keys.includes(issue.key) && issue.state === 'open')
    if (!chosen.length) throw new Error('Choose at least one open issue')
    markIssues(taskId, chosen, 'sent')
    reopen(task, crew)
    setStage(taskId, 'Review fix')
    const count = `${chosen.length} issue${chosen.length === 1 ? '' : 's'}`
    recordSystemEvent(taskId, `You sent ${count} to the builder.`)
    note(taskId, 'in_progress', `You sent ${count} to the builder`, chosen.map((issue) => `- [${issue.severity}] ${issue.body}`).join('\n'))
    const prompt = issueFixPrompt(chosen)
    const builder = [...crews.workers(taskId)].reverse().find((worker) => worker.role === 'builder' && worker.cwd === task.cwd && worker.sessionId)
    if (builder) resumeWorker(taskId, builder.id, prompt)
    else await spawnWorker(taskId, { role: 'builder', label: `Issue fixer · round ${crew.round}`, seat: crew.workflow.roles.builder?.[0] ?? fallbackSeat(crew), anvilContext: [prompt] })
  }

  const cancel: CrewEngine['cancel'] = (taskId) => {
    const crew = crews.get(taskId)
    if (!crew || crew.status === 'complete' || crew.status === 'cancelled') return false
    if (idleStates.has(taskId)) {
      pendingRoutes.delete(taskId)
      recordSystemEvent(taskId, 'Stop requested by user.')
      agentProcesses.cancel(taskId)
      restoreIdle(taskId)
      return true
    }
    crews.update(taskId, { status: 'cancelled' })
    recordSystemEvent(taskId, 'Stop requested by user.')
    const cancelled = agentProcesses.cancel(taskId)
    if (!agentProcesses.isTaskActive(taskId)) void finish(taskId, 'cancelled')
    return cancelled || true
  }

  const callTool: CrewEngine['callTool'] = (owner, name, args) => {
    const worker = crews.worker(owner.taskId, owner.workerId)
    if (!worker) throw new Error('Crew worker not found')
    if (name === 'anvil_route') return applyRoute(worker, args)
    return handleCrewTool(patternContext, worker, name, args, store.getTask(owner.taskId), () => broadcast(owner.taskId))
  }

  return {
    crews,
    start,
    snapshot: (taskId) => crews.snapshot(taskId),
    message,
    answer,
    choose,
    pick,
    resolve,
    fix,
    cancel,
    callTool,
    isCrewTask: (taskId) => Boolean(store.getTask(taskId)?.crewPattern),
    resumeInterrupted
  }
}
