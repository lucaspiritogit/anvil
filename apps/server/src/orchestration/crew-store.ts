import { randomUUID } from 'node:crypto'
import { and, asc, eq } from 'drizzle-orm'
import type {
  Crew, CrewItem, CrewItemKind, CrewMessage, CrewResult, CrewResultKind, CrewRoute, CrewSnapshot, CrewWorker
} from '@anvil/protocol/crews'
import { crewItems, crewMessages, crewResults, crewWorkers, crews } from '../db/schema'
import type { Store } from '../store'

type CrewRow = typeof crews.$inferSelect
type WorkerRow = typeof crewWorkers.$inferSelect
type ItemRow = typeof crewItems.$inferSelect

function toCrew(row: CrewRow): Crew {
  return {
    taskId: row.taskId,
    pattern: row.pattern,
    workflow: row.workflow,
    stage: row.stage,
    round: row.round,
    status: row.status,
    userRequest: row.userRequest,
    ...(row.notes === null ? {} : { notes: row.notes }),
    ...(row.notesUpdatedAt === null ? {} : { notesUpdatedAt: row.notesUpdatedAt }),
    ...(row.brief === null ? {} : { brief: row.brief }),
    createdAt: row.createdAt,
    updatedAt: row.updatedAt
  }
}

function toWorker(row: WorkerRow): CrewWorker {
  return {
    id: row.id,
    taskId: row.taskId,
    role: row.role,
    label: row.label,
    agentId: row.agentId,
    ...(row.model === null ? {} : { model: row.model }),
    ...(row.reasoningEffort === null ? {} : { reasoningEffort: row.reasoningEffort }),
    ...(row.lens === null ? {} : { lens: row.lens }),
    status: row.status,
    assignment: row.assignment,
    ...(row.sessionId === null ? {} : { sessionId: row.sessionId }),
    ...(row.cwd === null ? {} : { cwd: row.cwd }),
    ...(row.error === null ? {} : { error: row.error }),
    inputTokens: row.inputTokens,
    outputTokens: row.outputTokens,
    cachedTokens: row.cachedTokens,
    totalTokens: row.totalTokens,
    costUsd: row.costUsd,
    contextUsed: row.contextUsed,
    contextSize: row.contextSize,
    createdAt: row.createdAt,
    ...(row.startedAt === null ? {} : { startedAt: row.startedAt }),
    ...(row.endedAt === null ? {} : { endedAt: row.endedAt }),
    ...(row.turns === null ? {} : { turns: row.turns })
  }
}

function toMessage(row: typeof crewMessages.$inferSelect): CrewMessage {
  return { id: row.id, taskId: row.taskId, text: row.text, targets: row.targets, ...(row.route === null ? {} : { route: row.route }), createdAt: row.createdAt }
}

function toItem(row: ItemRow): CrewItem {
  return {
    id: row.id,
    taskId: row.taskId,
    ...(row.workerId === null ? {} : { workerId: row.workerId }),
    kind: row.kind,
    title: row.title,
    ...(row.body === null ? {} : { body: row.body }),
    ...(row.reply === null ? {} : { reply: row.reply }),
    ...(row.options === null ? {} : { options: row.options }),
    ...(row.groupId === null ? {} : { groupId: row.groupId }),
    ...(row.custom === null ? {} : { custom: row.custom }),
    createdAt: row.createdAt,
    ...(row.resolvedAt === null ? {} : { resolvedAt: row.resolvedAt })
  }
}

export type CrewWorkerPatch = Partial<Omit<CrewWorker, 'id' | 'taskId' | 'createdAt'>>

/** Crew records live in the workspace database that owns the crew's task. */
export class CrewStore {
  constructor(private readonly store: Store) {}

  private db(taskId: string) {
    return this.store.taskDatabase(taskId)
  }

  create(crew: Omit<Crew, 'createdAt' | 'updatedAt'>): Crew {
    const now = Date.now()
    const row = this.db(crew.taskId).insert(crews).values({ ...crew, createdAt: now, updatedAt: now }).returning().get()
    return toCrew(row)
  }

  get(taskId: string): Crew | undefined {
    if (!this.store.getTask(taskId)) return undefined
    const row = this.db(taskId).select().from(crews).where(eq(crews.taskId, taskId)).get()
    return row ? toCrew(row) : undefined
  }

  require(taskId: string): Crew {
    const crew = this.get(taskId)
    if (!crew) throw new Error('Crew not found')
    return crew
  }

  update(taskId: string, patch: Partial<Pick<Crew, 'stage' | 'round' | 'status' | 'pattern' | 'workflow'>>): Crew {
    const row = this.db(taskId).update(crews).set({ ...patch, updatedAt: Date.now() })
      .where(eq(crews.taskId, taskId)).returning().get()
    if (!row) throw new Error('Crew not found')
    return toCrew(row)
  }

  /** Replaces the routing orchestrator's notes whole; empty notes clear them. */
  setNotes(taskId: string, notes: string | undefined): Crew {
    const now = Date.now()
    const row = this.db(taskId).update(crews).set({ notes: notes ?? null, notesUpdatedAt: notes === undefined ? null : now, updatedAt: now })
      .where(eq(crews.taskId, taskId)).returning().get()
    if (!row) throw new Error('Crew not found')
    return toCrew(row)
  }

  /** Keeps the orchestrator's brief for the crew's workers until they start, and for builders that start later. */
  setBrief(taskId: string, brief: string | undefined): Crew {
    const row = this.db(taskId).update(crews).set({ brief: brief ?? null, updatedAt: Date.now() })
      .where(eq(crews.taskId, taskId)).returning().get()
    if (!row) throw new Error('Crew not found')
    return toCrew(row)
  }

  /** How many routing turns the orchestrator's current session has run. */
  routerTurns(taskId: string): number {
    return this.db(taskId).select({ routerTurns: crews.routerTurns }).from(crews).where(eq(crews.taskId, taskId)).get()?.routerTurns ?? 0
  }

  setRouterTurns(taskId: string, routerTurns: number): void {
    this.db(taskId).update(crews).set({ routerTurns }).where(eq(crews.taskId, taskId)).run()
  }

  addWorker(worker: Omit<CrewWorker, 'id' | 'createdAt' | 'inputTokens' | 'outputTokens' | 'cachedTokens' | 'totalTokens' | 'costUsd'>): CrewWorker {
    const row = this.db(worker.taskId).insert(crewWorkers).values({
      ...worker,
      id: randomUUID(),
      model: worker.model ?? null,
      reasoningEffort: worker.reasoningEffort ?? null,
      lens: worker.lens ?? null,
      sessionId: worker.sessionId ?? null,
      cwd: worker.cwd ?? null,
      error: worker.error ?? null,
      contextUsed: worker.contextUsed ?? null,
      contextSize: worker.contextSize ?? null,
      startedAt: worker.startedAt ?? null,
      endedAt: worker.endedAt ?? null,
      turns: worker.turns ?? null,
      createdAt: Date.now()
    }).returning().get()
    return toWorker(row)
  }

  workers(taskId: string): CrewWorker[] {
    return this.db(taskId).select().from(crewWorkers).where(eq(crewWorkers.taskId, taskId))
      .orderBy(asc(crewWorkers.createdAt)).all().map(toWorker)
  }

  worker(taskId: string, workerId: string): CrewWorker | undefined {
    const row = this.db(taskId).select().from(crewWorkers)
      .where(and(eq(crewWorkers.taskId, taskId), eq(crewWorkers.id, workerId))).get()
    return row ? toWorker(row) : undefined
  }

  updateWorker(taskId: string, workerId: string, patch: CrewWorkerPatch): CrewWorker {
    const values: Partial<typeof crewWorkers.$inferInsert> = {}
    for (const [key, value] of Object.entries(patch)) (values as Record<string, unknown>)[key] = value === undefined ? null : value
    const row = this.db(taskId).update(crewWorkers).set(values)
      .where(and(eq(crewWorkers.taskId, taskId), eq(crewWorkers.id, workerId))).returning().get()
    if (!row) throw new Error('Crew worker not found')
    return toWorker(row)
  }

  addMessage(taskId: string, text: string, targets: string[]): CrewMessage {
    return toMessage(this.db(taskId).insert(crewMessages).values({ id: randomUUID(), taskId, text, targets, createdAt: Date.now() }).returning().get())
  }

  messages(taskId: string): CrewMessage[] {
    return this.db(taskId).select().from(crewMessages).where(eq(crewMessages.taskId, taskId))
      .orderBy(asc(crewMessages.createdAt)).all().map(toMessage)
  }

  routeMessage(taskId: string, messageId: string, route: CrewRoute): void {
    this.db(taskId).update(crewMessages).set({ route }).where(and(eq(crewMessages.taskId, taskId), eq(crewMessages.id, messageId))).run()
  }

  /** Messages routed to a worker, in the order the user sent them. */
  messagesFor(taskId: string, workerId: string): CrewMessage[] {
    return this.messages(taskId).filter((message) => message.targets.length === 0 || message.targets.includes(workerId))
  }

  addItem(taskId: string, item: { workerId?: string; kind: CrewItemKind; title: string; body?: string; options?: string[]; groupId?: string }): CrewItem {
    const row = this.db(taskId).insert(crewItems).values({
      id: randomUUID(), taskId, workerId: item.workerId ?? null, kind: item.kind, title: item.title,
      body: item.body ?? null, reply: null, options: item.options ?? null, groupId: item.groupId ?? null, custom: null, createdAt: Date.now(), resolvedAt: null
    }).returning().get()
    return toItem(row)
  }

  items(taskId: string): CrewItem[] {
    return this.db(taskId).select().from(crewItems).where(eq(crewItems.taskId, taskId))
      .orderBy(asc(crewItems.createdAt)).all().map(toItem)
  }

  updateItem(taskId: string, itemId: string, patch: Partial<Pick<CrewItem, 'kind' | 'title' | 'body' | 'reply' | 'custom' | 'resolvedAt'>>): CrewItem {
    const values: Partial<typeof crewItems.$inferInsert> = {}
    for (const [key, value] of Object.entries(patch)) (values as Record<string, unknown>)[key] = value === undefined ? null : value
    const row = this.db(taskId).update(crewItems).set(values)
      .where(and(eq(crewItems.taskId, taskId), eq(crewItems.id, itemId))).returning().get()
    if (!row) throw new Error('Checklist item not found')
    return toItem(row)
  }

  addResult(taskId: string, result: { workerId?: string; round: number; kind: CrewResultKind; payload: unknown }): CrewResult {
    const row = this.db(taskId).insert(crewResults).values({
      id: randomUUID(), taskId, workerId: result.workerId ?? null, round: result.round, kind: result.kind,
      payload: result.payload, createdAt: Date.now()
    }).returning().get()
    return { id: row.id, taskId: row.taskId, ...(row.workerId === null ? {} : { workerId: row.workerId }), round: row.round, kind: row.kind, payload: row.payload, createdAt: row.createdAt }
  }

  updateResult(taskId: string, id: string, payload: unknown): void {
    this.db(taskId).update(crewResults).set({ payload }).where(and(eq(crewResults.taskId, taskId), eq(crewResults.id, id))).run()
  }

  results(taskId: string): CrewResult[] {
    return this.db(taskId).select().from(crewResults).where(eq(crewResults.taskId, taskId))
      .orderBy(asc(crewResults.createdAt)).all()
      .map((row) => ({ id: row.id, taskId: row.taskId, ...(row.workerId === null ? {} : { workerId: row.workerId }), round: row.round, kind: row.kind, payload: row.payload, createdAt: row.createdAt }))
  }

  snapshot(taskId: string): CrewSnapshot {
    return {
      crew: this.require(taskId),
      workers: this.workers(taskId),
      messages: this.messages(taskId),
      items: this.items(taskId),
      results: this.results(taskId)
    }
  }

  /** Every crew in a workspace that was still working when the app stopped. */
  unfinished(workspaceTaskIds: string[]): Crew[] {
    return workspaceTaskIds.map((taskId) => this.get(taskId))
      .filter((crew): crew is Crew => crew !== undefined && (crew.status === 'running' || crew.status === 'waiting'))
  }
}
