package dev.anvil.android.protocol

data class OpenGate(
    val taskId: String,
    val openedAt: Long,
    val approval: Boolean,
    val text: String,
    val factory: String,
    val stage: String,
)

sealed interface GateReply {
    data object Approve : GateReply
    data object Stop : GateReply
    data class Revise(val feedback: String) : GateReply
    data class Answer(val text: String) : GateReply
}

fun openGate(task: Task): OpenGate? {
    val run = task.factoryRun ?: return null
    val text = run.waitingFor ?: return null
    if (task.status != "pending" || task.settledAt != null) return null
    return OpenGate(
        taskId = task.id,
        openedAt = task.endedAt ?: return null,
        approval = run.gateKind != "question",
        text = text,
        factory = run.name,
        stage = run.stage,
    )
}

fun canReply(task: Task): Boolean = task.settledAt == null && task.factoryRun?.waitingFor == null
