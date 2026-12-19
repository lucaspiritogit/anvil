import { eq, sql } from 'drizzle-orm'
import type { TaskConversationState, TaskExecutionState } from '@anvil/protocol/types'
import { taskConversations, taskExecutions } from '../db/schema'
import { sqliteTransaction } from '../sqlite-transaction'
import type { AnvilDatabase } from '../workspace-storage'

export function migrateConversationState(db: AnvilDatabase): void {
  sqliteTransaction(db.$client, () => {
    const legacy = db.select().from(taskExecutions).where(sql`
      json_type(${taskExecutions.state}, '$.routing') is not null or
      json_type(${taskExecutions.state}, '$.handoff') is not null
    `).all()
    for (const row of legacy) {
      const { routing, handoff, ...state } = row.state as TaskExecutionState & TaskConversationState
      db.insert(taskConversations).values({ taskId: row.taskId, routing, handoff }).onConflictDoNothing().run()
      db.update(taskExecutions).set({ state }).where(eq(taskExecutions.taskId, row.taskId)).run()
    }
  }, 'immediate')
}

export function readConversationState(db: AnvilDatabase, taskId: string): TaskConversationState {
  const row = db.select().from(taskConversations).where(eq(taskConversations.taskId, taskId)).get()
  return {
    ...(row?.routing ? { routing: row.routing } : {}),
    ...(row?.handoff ? { handoff: row.handoff } : {})
  }
}

export function writeConversationState(db: AnvilDatabase, taskId: string, state: TaskConversationState): void {
  if (!state.routing && !state.handoff) {
    db.delete(taskConversations).where(eq(taskConversations.taskId, taskId)).run()
    return
  }
  const fields = { routing: state.routing ?? null, handoff: state.handoff ?? null }
  db.insert(taskConversations).values({ taskId, ...fields }).onConflictDoUpdate({ target: taskConversations.taskId, set: fields }).run()
}
