package dev.anvil.android.protocol

import kotlinx.serialization.Serializable
import kotlinx.serialization.json.Json

val AnvilJson = Json {
    ignoreUnknownKeys = true
    explicitNulls = false
    coerceInputValues = true
}

@Serializable
data class ServerHealth(
    val ok: Boolean = false,
    val service: String = "",
    val version: String = "",
    val build: String = "",
    val ready: Boolean = true,
)

@Serializable
data class Workspace(val id: String, val name: String)

@Serializable
data class Project(
    val id: String,
    val name: String,
    val path: String,
    val shipPushes: Boolean = true,
    val shipBranch: String? = null,
)

@Serializable
data class ComposerPreferences(
    val agentId: String = "",
    val modelsByAgent: Map<String, String> = emptyMap(),
    val reasoningByAgentModel: Map<String, String> = emptyMap(),
)

@Serializable
data class WorkspacePreferences(
    val composer: ComposerPreferences = ComposerPreferences(),
    val lastProjectId: String? = null,
)

@Serializable
data class WorkspaceSnapshot(
    val workspaces: List<Workspace>,
    val workspace: Workspace,
    val preferences: WorkspacePreferences,
    val projects: List<Project>,
    val tasks: List<Task>,
)

@Serializable
data class WorkspacePreferencesChange(val workspaceId: String, val preferences: WorkspacePreferences)

@Serializable
data class FactoryRun(
    val name: String,
    val stage: String,
    val waitingFor: String? = null,
    val gateKind: String? = null,
)

@Serializable
data class QueuedPrompt(val id: String, val message: String)

@Serializable
data class MergeConflict(val id: String, val targetBranch: String)

@Serializable
data class TaskTriage(val seenAt: Long? = null)

@Serializable
data class Task(
    val id: String,
    val workspaceId: String,
    val projectId: String? = null,
    val parentTaskId: String? = null,
    val kind: String = "task",
    val checkoutMode: String = "worktree",
    val agentLabel: String,
    val model: String? = null,
    val prompt: String,
    val title: String,
    val status: String,
    val deliveryStatus: String,
    val startedAt: Long,
    val endedAt: Long? = null,
    val settledAt: Long? = null,
    val error: String? = null,
    val deliveryError: String? = null,
    val lastMessage: String? = null,
    val branchName: String? = null,
    val baseBranch: String? = null,
    val baseCommit: String? = null,
    val headCommit: String? = null,
    val shippedCommit: String? = null,
    val pushedCommit: String? = null,
    val reviewPaths: List<String>? = null,
    val filesChanged: Int = 0,
    val additions: Int = 0,
    val deletions: Int = 0,
    val sessionId: String? = null,
    val factoryRun: FactoryRun? = null,
    val mergeConflict: MergeConflict? = null,
    val promptQueue: List<QueuedPrompt> = emptyList(),
    val triage: TaskTriage? = null,
) {
    val isSession: Boolean get() = kind == "session"
    val isLocal: Boolean get() = checkoutMode == "local"
    val activityAt: Long get() = endedAt ?: startedAt
}
