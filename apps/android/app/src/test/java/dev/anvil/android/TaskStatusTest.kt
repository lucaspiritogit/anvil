package dev.anvil.android

import dev.anvil.android.protocol.AnvilJson
import dev.anvil.android.protocol.FactoryRun
import dev.anvil.android.protocol.Task
import dev.anvil.android.protocol.TaskGroup
import dev.anvil.android.protocol.TaskTriage
import dev.anvil.android.protocol.groupTasks
import dev.anvil.android.protocol.taskGroup
import dev.anvil.android.protocol.taskStatusLabel
import kotlinx.serialization.json.decodeFromJsonElement
import org.junit.Assert.assertEquals
import org.junit.Test

class TaskStatusTest {
    private val base = AnvilJson.decodeFromJsonElement<Task>(Contract.event("task:updated")).copy(factoryRun = null)

    private fun check(task: Task, group: TaskGroup, label: String) {
        assertEquals(label, taskStatusLabel(task))
        assertEquals(label, group, taskGroup(task))
    }

    @Test
    fun `labels and groups tasks like the desktop app`() {
        val waiting = FactoryRun(name = "Builder", stage = "plan", waitingFor = "Plan")
        check(base.copy(factoryRun = waiting), TaskGroup.NeedsYou, "Approval required")
        check(base.copy(factoryRun = waiting.copy(gateKind = "question")), TaskGroup.NeedsYou, "Needs input")
        check(base, TaskGroup.Working, "Queued")
        check(base.copy(status = "running"), TaskGroup.Working, "Running")
        check(base.copy(status = "succeeded", deliveryStatus = "reviewable"), TaskGroup.NeedsYou, "Ready for review")
        check(base.copy(status = "succeeded", deliveryStatus = "merge_conflict"), TaskGroup.Working, "Resolving conflicts")
        check(base.copy(status = "succeeded", deliveryStatus = "approved"), TaskGroup.Done, "Shipped")
        check(base.copy(status = "failed"), TaskGroup.NeedsYou, "Failed")
        check(base.copy(error = "Budget paused: limit reached"), TaskGroup.NeedsYou, "Budget paused")
        val session = base.copy(kind = "session", status = "succeeded", deliveryStatus = "unavailable")
        check(session, TaskGroup.NeedsYou, "New reply")
        check(session.copy(triage = TaskTriage(seenAt = session.endedAt)), TaskGroup.Done, "Idle")
        check(session.copy(lastMessage = "Which branch?", triage = TaskTriage(seenAt = session.endedAt)), TaskGroup.NeedsYou, "Needs input")
        check(base.copy(status = "succeeded", settledAt = 1), TaskGroup.Archived, "Done")
    }

    @Test
    fun `orders groups and puts the latest task first`() {
        val running = base.copy(id = "running", status = "running")
        val older = base.copy(id = "older", status = "failed", endedAt = 1)
        val newer = base.copy(id = "newer", status = "failed", endedAt = 2)
        val groups = groupTasks(listOf(running, older, newer))
        assertEquals(listOf(TaskGroup.NeedsYou, TaskGroup.Working), groups.keys.toList())
        assertEquals(listOf("newer", "older"), groups.getValue(TaskGroup.NeedsYou).map { it.id })
    }
}
