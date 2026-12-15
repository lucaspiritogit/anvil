import type { AgentExecutor } from './agent-executor'

export type { TaskInput, TaskEvent, TaskResult } from './agent-executor'

export interface AgentClientProtocol extends AgentExecutor {}
