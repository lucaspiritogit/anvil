package dev.anvil.android.state

import dev.anvil.android.net.AnvilApi
import dev.anvil.android.net.ConnectionException
import dev.anvil.android.net.Rpc
import dev.anvil.android.net.RpcRequest
import dev.anvil.android.net.StreamSignal
import dev.anvil.android.protocol.Agent
import dev.anvil.android.protocol.AnvilJson
import dev.anvil.android.protocol.GateReply
import dev.anvil.android.protocol.ModelCatalogue
import dev.anvil.android.protocol.NewTask
import dev.anvil.android.protocol.OpenGate
import dev.anvil.android.protocol.Project
import dev.anvil.android.protocol.ProjectBranches
import dev.anvil.android.protocol.ProjectGitStatus
import dev.anvil.android.protocol.Task
import dev.anvil.android.protocol.TaskDiff
import dev.anvil.android.protocol.TaskEvent
import dev.anvil.android.protocol.TaskRewound
import dev.anvil.android.protocol.Workspace
import dev.anvil.android.protocol.WorkspacePreferences
import dev.anvil.android.protocol.WorkspacePreferencesChange
import dev.anvil.android.protocol.WorkspaceSnapshot
import dev.anvil.android.protocol.openGate
import dev.anvil.android.protocol.reasoningEffort
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.async
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch
import kotlinx.serialization.SerializationException
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.decodeFromJsonElement

sealed interface Connection {
    data object Connecting : Connection
    data object Online : Connection
    data class Offline(val message: String) : Connection
}

data class AnvilState(
    val connection: Connection = Connection.Connecting,
    val loaded: Boolean = false,
    val workspaces: List<Workspace> = emptyList(),
    val workspace: Workspace? = null,
    val preferences: WorkspacePreferences = WorkspacePreferences(),
    val projects: List<Project> = emptyList(),
    val tasks: Map<String, Task> = emptyMap(),
    val shipping: Set<String> = emptySet(),
    val shipErrors: Map<String, String> = emptyMap(),
)

class OutdatedGateException : Exception("This question has changed. Read the latest version before answering.")

class NoWorkspaceException : Exception("Anvil has not loaded a workspace yet.")

class ProjectUnavailableException(message: String) : Exception(message)

const val UNREADABLE_REPLY = "Anvil sent data this version of the app cannot read. Update the app."

fun reconnectDelay(attempt: Int): Long = minOf(15_000L, 1_000L shl attempt.coerceAtMost(4))

class AnvilStore(
    private val api: AnvilApi,
    private val scope: CoroutineScope,
    private val retryDelay: (Int) -> Long = ::reconnectDelay,
) {
    private val mutableState = MutableStateFlow(AnvilState())
    val state: StateFlow<AnvilState> = mutableState.asStateFlow()
    val output = OutputController(api, scope)

    private var connectionJob: Job? = null
    private var inFlightChanges: LinkedHashMap<String, Task?>? = null
    private var snapshotSuperseded = false
    private val deletedTasks = mutableSetOf<String>()

    fun start() {
        if (connectionJob?.isActive == true) return
        connectionJob = scope.launch { connect() }
    }

    fun stop() {
        connectionJob?.cancel()
        connectionJob = null
        inFlightChanges = null
        mutableState.update { it.copy(connection = Connection.Connecting) }
    }

    fun retryNow() {
        stop()
        start()
    }

    private suspend fun connect() {
        var attempt = 0
        while (true) {
            val message = try {
                coroutineScope {
                    api.events().collect { signal ->
                        when (signal) {
                            StreamSignal.Opened -> launch {
                                refresh()
                                attempt = 0
                            }
                            is StreamSignal.Message -> receive(signal)
                        }
                    }
                }
                "Anvil closed the live connection."
            } catch (error: CancellationException) {
                throw error
            } catch (_: SerializationException) {
                UNREADABLE_REPLY
            } catch (error: Exception) {
                error.message ?: "Lost the connection to Anvil."
            }
            inFlightChanges = null
            mutableState.update { it.copy(connection = Connection.Offline(message)) }
            delay(retryDelay(attempt++))
        }
    }

    private suspend fun refresh() {
        if (!api.health().ready) throw ConnectionException("Anvil is still starting.")
        val changes = LinkedHashMap<String, Task?>()
        inFlightChanges = changes
        snapshotSuperseded = false
        val snapshot = AnvilJson.decodeFromJsonElement<WorkspaceSnapshot>(api.invoke(Rpc.snapshot()))
        if (!snapshotSuperseded) {
            applySnapshot(snapshot)
            for ((id, task) in changes) if (task == null) removeTask(id) else putTask(task)
        }
        inFlightChanges = null
        mutableState.update { it.copy(connection = Connection.Online) }
        output.refetch()
    }

    private fun applySnapshot(snapshot: WorkspaceSnapshot) {
        deletedTasks.clear()
        mutableState.update {
            it.copy(
                loaded = true,
                workspaces = snapshot.workspaces,
                workspace = snapshot.workspace,
                preferences = snapshot.preferences,
                projects = snapshot.projects,
                tasks = snapshot.tasks.associateBy(Task::id),
            )
        }
    }

    private fun receive(message: StreamSignal.Message) {
        val payload = message.payload
        when (message.channel) {
            "task:updated" -> {
                val task = decode<Task>(payload)
                inFlightChanges?.put(task.id, task)
                putTask(task)
            }
            "task:deleted" -> {
                val id = (payload as? JsonPrimitive)?.contentOrNull ?: return
                inFlightChanges?.put(id, null)
                removeTask(id)
            }
            "task:event" -> output.receive(decode<TaskEvent>(payload))
            "task:rewound" -> output.rewound(decode<TaskRewound>(payload).taskId)
            "workspaces:selected" -> {
                snapshotSuperseded = true
                applySnapshot(decode(payload))
            }
            "workspaces:changed" -> {
                val workspaces = decode<List<Workspace>>(payload)
                mutableState.update { state ->
                    state.copy(
                        workspaces = workspaces,
                        workspace = workspaces.find { it.id == state.workspace?.id } ?: state.workspace,
                    )
                }
            }
            "workspaces:preferences:changed" -> {
                val change = decode<WorkspacePreferencesChange>(payload)
                mutableState.update { if (it.workspace?.id == change.workspaceId) it.copy(preferences = change.preferences) else it }
            }
            "projects:changed" -> {
                val projects = decode<List<Project>>(payload)
                mutableState.update { it.copy(projects = projects) }
            }
        }
    }

    private inline fun <reified T> decode(payload: JsonElement): T = AnvilJson.decodeFromJsonElement(payload)

    private fun putTask(task: Task) {
        if (task.id in deletedTasks) return
        if (task.deliveryStatus == "approved" || task.deliveryStatus == "merge_conflict") {
            mutableState.update { it.copy(shipping = it.shipping - task.id, shipErrors = it.shipErrors - task.id) }
        }
        mutableState.update { if (task.workspaceId == it.workspace?.id) it.copy(tasks = it.tasks + (task.id to task)) else it }
    }

    private fun removeTask(id: String) {
        deletedTasks += id
        mutableState.update { it.copy(tasks = it.tasks - id) }
    }

    private suspend fun change(request: RpcRequest): JsonElement =
        scope.async { runCatching { api.invoke(request) } }.await().getOrThrow()

    fun openTask(taskId: String) {
        output.open(taskId)
        val task = state.value.tasks[taskId] ?: return
        if ((task.status == "failed" || task.status == "succeeded") && task.triage?.seenAt != task.activityAt) {
            scope.launch { runCatching { api.invoke(Rpc.markSeen(taskId, task.activityAt)) } }
        }
    }

    suspend fun reply(taskId: String, message: String, queue: Boolean) {
        change(Rpc.reply(taskId, message, queue))
    }

    suspend fun answerGate(gate: OpenGate, reply: GateReply) {
        val current = state.value.tasks[gate.taskId]?.let(::openGate)
        if (current != gate) throw OutdatedGateException()
        change(Rpc.answerGate(gate, reply))
    }

    suspend fun cancel(taskId: String) {
        change(Rpc.cancel(taskId))
    }

    suspend fun agents(): List<Agent> = decode(api.invoke(Rpc.agents()))

    suspend fun models(agentId: String): ModelCatalogue =
        decode(api.invoke(Rpc.models(agentId, state.value.workspace?.id ?: throw NoWorkspaceException())))

    suspend fun startTask(projectId: String, agent: Agent, model: String, catalogue: ModelCatalogue?, prompt: String): Task {
        val current = state.value
        val workspace = current.workspace ?: throw NoWorkspaceException()
        val task = decode<Task>(
            change(
                Rpc.start(
                    NewTask(
                        workspaceId = workspace.id,
                        projectId = projectId,
                        agentId = agent.id,
                        prompt = prompt,
                        model = model,
                        reasoningEffort = reasoningEffort(current.preferences.composer, catalogue, agent.id, model),
                        checkoutMode = if (agent.localOnly) "local" else "worktree",
                        startBase = if (agent.localOnly) null else worktreeBase(projectId),
                    ),
                ),
            ),
        )
        if (task.id !in state.value.tasks) putTask(task)
        return task
    }

    private suspend fun worktreeBase(projectId: String): String? {
        val status = decode<ProjectGitStatus>(api.invoke(Rpc.gitStatus(projectId)))
        if (!status.pathExists || !status.gitAvailable) throw ProjectUnavailableException("Anvil cannot use Git in this project's folder. Check the project on your computer.")
        if (!status.isRepository) throw ProjectUnavailableException("This project is not a Git repository yet. Start its first task from Anvil on your computer.")
        return decode<ProjectBranches>(api.invoke(Rpc.branches(projectId))).defaultWorktreeBase?.ref
    }

    suspend fun diff(taskId: String): TaskDiff = decode(api.invoke(Rpc.diff(taskId)))

    suspend fun shipTarget(task: Task, project: Project): String? {
        if (!task.isLocal && project.shipBranch != null) return project.shipBranch
        val branches = runCatching { decode<ProjectBranches>(api.invoke(Rpc.branches(project.id))) }
            .onFailure { if (it is CancellationException) throw it }
            .getOrNull()
        return if (task.isLocal) branches?.currentBranch else branches?.defaultBranch
    }

    fun ship(taskId: String, push: Boolean) {
        if (taskId in state.value.shipping) return
        mutableState.update { it.copy(shipping = it.shipping + taskId, shipErrors = it.shipErrors - taskId) }
        scope.launch {
            try {
                api.invoke(Rpc.ship(taskId, push))
            } catch (error: CancellationException) {
                throw error
            } catch (error: Exception) {
                val shipped = state.value.tasks[taskId]?.deliveryStatus == "approved"
                if (!shipped) mutableState.update { it.copy(shipErrors = it.shipErrors + (taskId to (error.message ?: "Could not ship."))) }
            } finally {
                mutableState.update { it.copy(shipping = it.shipping - taskId) }
            }
        }
    }

    fun dismissShipError(taskId: String) {
        mutableState.update { it.copy(shipErrors = it.shipErrors - taskId) }
    }

    suspend fun selectWorkspace(workspaceId: String) {
        val snapshot = decode<WorkspaceSnapshot>(change(Rpc.selectWorkspace(workspaceId)))
        if (state.value.workspace?.id != snapshot.workspace.id) {
            snapshotSuperseded = true
            applySnapshot(snapshot)
        }
    }
}
