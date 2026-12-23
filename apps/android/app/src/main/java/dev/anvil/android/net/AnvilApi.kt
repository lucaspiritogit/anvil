package dev.anvil.android.net

import dev.anvil.android.protocol.GateReply
import dev.anvil.android.protocol.NewTask
import dev.anvil.android.protocol.OpenGate
import dev.anvil.android.protocol.ServerHealth
import dev.anvil.android.protocol.TASK_EVENT_PAGE_SIZE
import kotlinx.coroutines.flow.Flow
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put
import kotlinx.serialization.json.putJsonObject

data class RpcRequest(
    val channel: String,
    val input: JsonElement? = null,
    val readOnly: Boolean = false,
    val timeoutSeconds: Long = if (readOnly) 60 else 120,
)

object Rpc {
    fun snapshot() = RpcRequest("workspaces:snapshot", readOnly = true)

    fun selectWorkspace(workspaceId: String) = RpcRequest("workspaces:select", JsonPrimitive(workspaceId))

    fun eventsPage(taskId: String, before: Long? = null, after: Long? = null) = RpcRequest(
        "tasks:events-page",
        buildJsonObject {
            put("taskId", taskId)
            put("limit", TASK_EVENT_PAGE_SIZE)
            before?.let { putJsonObject("before") { put("taskId", taskId); put("sequence", it) } }
            after?.let { putJsonObject("after") { put("taskId", taskId); put("sequence", it) } }
        },
        readOnly = true,
    )

    fun markSeen(taskId: String, activityAt: Long) = RpcRequest(
        "tasks:triage",
        buildJsonObject {
            put("taskId", taskId)
            put("read", true)
            put("activityAt", activityAt)
        },
    )

    fun reply(taskId: String, message: String, queue: Boolean) = RpcRequest(
        "tasks:steer",
        buildJsonObject {
            put("taskId", taskId)
            put("message", message)
            put("mode", if (queue) "queue" else "steer")
        },
    )

    fun answerGate(gate: OpenGate, reply: GateReply): RpcRequest {
        val (message, decision) = when (reply) {
            GateReply.Approve -> "Approve" to "approve"
            GateReply.Stop -> "Stop" to "stop"
            is GateReply.Revise -> reply.feedback.trim() to "revise"
            is GateReply.Answer -> reply.text.trim() to null
        }
        require(message.isNotEmpty()) { "Write a reply first." }
        require(gate.approval == (decision != null)) { "This reply does not fit the question." }
        return RpcRequest(
            "tasks:steer",
            buildJsonObject {
                put("taskId", gate.taskId)
                put("message", message)
                put("gateOpenedAt", gate.openedAt)
                decision?.let { put("gateDecision", it) }
            },
        )
    }

    fun agents() = RpcRequest("agents:list", readOnly = true)

    fun models(agentId: String, workspaceId: String) = RpcRequest(
        "agents:models",
        buildJsonObject {
            put("agentId", agentId)
            put("workspaceId", workspaceId)
        },
        readOnly = true,
    )

    fun gitStatus(projectId: String) = RpcRequest("projects:git-status", JsonPrimitive(projectId), readOnly = true)

    fun branches(projectId: String) = RpcRequest("projects:branches", JsonPrimitive(projectId), readOnly = true)

    fun start(task: NewTask) = RpcRequest(
        "tasks:start",
        buildJsonObject {
            put("workspaceId", task.workspaceId)
            put("projectId", task.projectId)
            put("agentId", task.agentId)
            put("prompt", task.prompt)
            put("model", task.model)
            put("checkoutMode", task.checkoutMode)
            task.reasoningEffort?.let { put("reasoningEffort", it) }
            task.startBase?.let { put("startBase", it) }
        },
    )

    fun diff(taskId: String) = RpcRequest("tasks:diff", JsonPrimitive(taskId), readOnly = true)

    fun ship(taskId: String, push: Boolean) = RpcRequest(
        "tasks:ship",
        buildJsonObject {
            put("taskId", taskId)
            put("push", push)
        },
        timeoutSeconds = 30 * 60,
    )

    fun cancel(taskId: String) = RpcRequest("tasks:cancel", JsonPrimitive(taskId))
}

sealed interface StreamSignal {
    data object Opened : StreamSignal
    data class Message(val channel: String, val payload: JsonElement) : StreamSignal
}

class RpcException(message: String, val status: Int) : Exception(message)

class ConnectionException(message: String) : Exception(message)

interface AnvilApi {
    suspend fun health(): ServerHealth
    suspend fun invoke(request: RpcRequest): JsonElement
    fun events(): Flow<StreamSignal>
}
