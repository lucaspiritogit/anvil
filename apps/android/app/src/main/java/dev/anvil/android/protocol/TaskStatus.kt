package dev.anvil.android.protocol

enum class TaskStatusKind(val label: String) {
    Running("Running"),
    NeedsInput("Needs input"),
    Review("Ready for review"),
    Done("Done"),
    Failed("Failed"),
    Idle("Idle"),
}

enum class TaskGroup(val label: String) {
    NeedsYou("Needs you"),
    Working("Working"),
    Done("Done"),
    Archived("Archived"),
}

private val workingDeliveries = setOf("finalizing", "did_not_commit", "merge_conflict")
private val greeting = Regex(
    "^(?:(?:hello|hi|hey)[!,. ]+)?(?:how can i help(?: you)?(?: today)?|what can i help you with|what would you like to work on(?: today)?)\\?$",
    RegexOption.IGNORE_CASE,
)

private fun isWorking(task: Task): Boolean =
    task.settledAt == null && (task.status == "running" || task.deliveryStatus in workingDeliveries)

private fun isFinishedUnseen(task: Task): Boolean =
    task.settledAt == null && !isWorking(task) && (task.status == "succeeded" || task.status == "failed") &&
        task.activityAt > (task.triage?.seenAt ?: 0)

private fun asksQuestion(task: Task): Boolean {
    val message = task.lastMessage?.trim() ?: return false
    return message.endsWith("?") && !greeting.matches(message)
}

private fun isBudgetPaused(task: Task): Boolean = task.error?.startsWith("Budget paused") == true ||
    (task.deliveryStatus == "preparing" && (task.deliveryError?.startsWith("Budget paused") == true ||
        task.deliveryError?.startsWith("Blocked") == true))

fun taskStatusKind(task: Task): TaskStatusKind = when {
    task.settledAt == null && task.factoryRun?.waitingFor != null && (task.status == "running" || task.status == "pending") -> TaskStatusKind.NeedsInput
    task.settledAt == null && isBudgetPaused(task) -> TaskStatusKind.NeedsInput
    isWorking(task) -> TaskStatusKind.Running
    task.settledAt != null -> when (task.status) {
        "failed" -> TaskStatusKind.Failed
        "succeeded" -> TaskStatusKind.Done
        else -> TaskStatusKind.Idle
    }
    task.status == "pending" || task.status == "cancelled" -> TaskStatusKind.Idle
    task.status == "failed" || task.deliveryStatus == "failed" || task.deliveryStatus == "agent_failed" -> TaskStatusKind.Failed
    asksQuestion(task) -> TaskStatusKind.NeedsInput
    task.deliveryStatus == "reviewable" -> TaskStatusKind.Review
    task.isSession -> if (isFinishedUnseen(task)) TaskStatusKind.Review else TaskStatusKind.Idle
    task.deliveryStatus == "approved" -> TaskStatusKind.Done
    task.deliveryStatus == "unavailable" -> TaskStatusKind.Idle
    else -> if (isFinishedUnseen(task)) TaskStatusKind.Review else TaskStatusKind.Done
}

fun taskStatusLabel(task: Task): String {
    val kind = taskStatusKind(task)
    return when {
        kind == TaskStatusKind.NeedsInput && isBudgetPaused(task) -> "Budget paused"
        kind == TaskStatusKind.NeedsInput && task.factoryRun?.waitingFor != null && task.factoryRun.gateKind != "question" -> "Approval required"
        task.deliveryStatus == "merge_conflict" -> "Resolving conflicts"
        task.status == "cancelled" -> "Cancelled"
        task.status == "pending" -> if (kind == TaskStatusKind.NeedsInput) kind.label else if (task.error != null) "Paused" else "Queued"
        task.deliveryStatus == "approved" -> "Shipped"
        kind == TaskStatusKind.Review && task.deliveryStatus != "reviewable" -> "New reply"
        else -> kind.label
    }
}

fun taskGroup(task: Task): TaskGroup {
    if (task.settledAt != null) return TaskGroup.Archived
    return when (taskStatusKind(task)) {
        TaskStatusKind.NeedsInput, TaskStatusKind.Review, TaskStatusKind.Failed -> TaskGroup.NeedsYou
        TaskStatusKind.Running -> TaskGroup.Working
        TaskStatusKind.Idle -> if (task.status == "pending") TaskGroup.Working else TaskGroup.Done
        TaskStatusKind.Done -> TaskGroup.Done
    }
}

fun groupTasks(tasks: Collection<Task>): Map<TaskGroup, List<Task>> =
    tasks.sortedByDescending { it.activityAt }.groupBy(::taskGroup).toSortedMap()
