import type { WorkspaceExecutionContext } from './workspace-execution'
import type { TaskEvent as OutputTaskEvent, TaskEventMedia, TaskStatus, TaskUsage, TaskImageAttachment } from '@anvil/protocol/types'

export interface AgentMcpServer {
  name: string
  url: string
  headers: Record<string, string>
  required: boolean
}

/** One Anvil agent turn. Issue persistence and validation belong to the Anvil issue tracker. */
export interface TaskInput {
  taskId: string
  workspace: WorkspaceExecutionContext
  issueId?: string
  mcpServers?: AgentMcpServer[]
  prompt: string
  images?: TaskImageAttachment[]
  /** Absolute task working directory. */
  cwd: string
  /** Project owning the Anvil issue tracker. */
  projectPath?: string
  model?: string
  /** Selected agent/model option ID; adapters translate it to their wire protocol. */
  reasoningEffort?: string
  resumeSessionId?: string
  /** Self-contained recovery context, used only when a saved session no longer exists. */
  resumeFallbackPrompt?: string
  /** Metadata drafting must not change project files or run privileged tools. */
  readOnly?: boolean
  factoryStage?: boolean
  /** Revalidate a resumed task immediately before dispatching its prompt. */
  beforeDispatch?: () => void
  /** The transport accepted this turn, not merely its session. */
  onStarted?: () => void
  /** Internal operational turn; never dispatched as a user prompt. */
  compactOnly?: boolean
  /** Context tokens the agent may hold before it compacts itself, when it supports a cap. */
  compactWindow?: number
  saveMedia?: (media: { eventId: string; source: string; bytes: Uint8Array }) => TaskEventMedia
  signal?: AbortSignal
}

/** Transport-independent events consumed by Anvil's output and persistence system. */
export type TaskEvent =
  | { type: 'output'; event: OutputTaskEvent }
  | { type: 'session'; taskId: string; sessionId: string }
  | { type: 'context'; taskId: string; contextUsed: number | null; contextSize: number | null }
  | { type: 'usage'; taskId: string; usage: TaskUsage }
  /** The agent answered and only these background jobs hold the turn open. Empty once it resumes. */
  | { type: 'waiting'; taskId: string; jobs: string[] }

export interface TaskResult {
  taskId: string
  issueId?: string
  status: Exclude<TaskStatus, 'running'>
  sessionId?: string
  /** Only this turn's assistant text, never replayed history or tool output. */
  output: string
  /** Paths reported by completed mutating tools. Git delivery remains authoritative. */
  changedFiles: string[]
  /** This execution's usage, when the agent supplies it. */
  usage?: TaskUsage
  stopReason?: string
  error?: string
  /** Only supplied after a transiently failed turn has ended or its server has stopped. */
  retry?: { source: 'provider' | 'transport'; afterMs?: number }
}

export interface TaskSteeringInput {
  taskId: string
  /** Must match the active execution, never an older task session. */
  sessionId: string
  message: string
}

/** Anvil's execution interface, independent of an agent's wire protocol. */
export interface AgentExecutor {
  /**
   * Runs one turn and emits normalized events before resolving. Operational failures
   * and cancellation return a result; no database or renderer dependencies belong here.
   */
  execute(input: TaskInput, onEvent: (event: TaskEvent) => void): Promise<TaskResult>
  /** Summarizes a saved session and resolves when the compaction turn ends. */
  compact?(input: TaskInput, onEvent: (event: TaskEvent) => void): Promise<TaskResult>
  /** Injects input into an active turn. Omitted for agents without live steering. */
  steer?(input: TaskSteeringInput): Promise<void>
  /** Ends a turn that has answered and only waits for background jobs, stopping those jobs. */
  finishWaiting?(taskId: string): boolean
  /** Permanently stops this executor and waits for its server and tools to exit. */
  close?(): Promise<void>
}
