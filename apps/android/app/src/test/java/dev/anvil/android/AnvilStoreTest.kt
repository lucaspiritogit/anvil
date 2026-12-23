package dev.anvil.android

import dev.anvil.android.net.RpcException
import dev.anvil.android.protocol.AnvilJson
import dev.anvil.android.protocol.GateReply
import dev.anvil.android.protocol.HistoryDirection
import dev.anvil.android.protocol.Task
import dev.anvil.android.protocol.Workspace
import dev.anvil.android.protocol.WorkspaceSnapshot
import dev.anvil.android.protocol.openGate
import dev.anvil.android.state.AnvilStore
import dev.anvil.android.state.Connection
import dev.anvil.android.state.OutdatedGateException
import dev.anvil.android.state.reconnectDelay
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.advanceTimeBy
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.decodeFromJsonElement
import kotlinx.serialization.json.jsonObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertThrows
import org.junit.Assert.assertTrue
import org.junit.Test

private fun JsonElement.with(vararg changes: Pair<String, JsonElement>): JsonElement =
    kotlinx.serialization.json.JsonObject(jsonObject + changes)

@OptIn(ExperimentalCoroutinesApi::class)
class AnvilStoreTest {
    private val api = FakeApi().apply { respond = { Contract.response("snapshot") } }
    private val updated = Contract.event("task:updated")

    private fun TestScope.store() = AnvilStore(api, backgroundScope, retryDelay = { 1_000 }).also {
        it.start()
        runCurrent()
    }

    @Test
    fun `decodes the shared samples`() {
        val snapshot = AnvilJson.decodeFromJsonElement<WorkspaceSnapshot>(Contract.response("snapshot"))
        assertEquals("default", snapshot.workspace.id)
        assertEquals(false, snapshot.projects.single().shipPushes)
        val task = AnvilJson.decodeFromJsonElement<Task>(updated)
        assertEquals("approval", task.factoryRun?.gateKind)
        assertEquals(1765000060000, task.endedAt)
    }

    @Test
    fun `loads the snapshot and follows task changes`() = runTest {
        val store = store()
        assertEquals(Connection.Online, store.state.value.connection)
        assertEquals(setOf("task-minimal"), store.state.value.tasks.keys)

        api.send("task:updated", updated)
        api.send("task:updated", updated.with("id" to JsonPrimitive("elsewhere"), "workspaceId" to JsonPrimitive("6f9619ff-8b86-4d01-b42d-00cf4fc964ff")))
        runCurrent()
        assertEquals(setOf("task-minimal", "task-gate"), store.state.value.tasks.keys)

        api.send("task:deleted", Contract.event("task:deleted"))
        api.send("task:updated", updated)
        api.send("workspaces:changed", Contract.event("workspaces:changed"))
        api.send("workspaces:preferences:changed", Contract.event("workspaces:preferences:changed"))
        runCurrent()
        assertEquals(setOf("task-minimal"), store.state.value.tasks.keys)
        assertEquals(Workspace("default", "Renamed"), store.state.value.workspace)
        assertNull(store.state.value.preferences.lastProjectId)
    }

    @Test
    fun `refetches after a dropped connection because missed events are not replayed`() = runTest {
        val store = store()
        api.send("task:updated", updated)
        runCurrent()
        api.drop()
        runCurrent()
        assertEquals(Connection.Offline("Lost the connection to Anvil."), store.state.value.connection)
        assertTrue("task-gate" in store.state.value.tasks)

        advanceTimeBy(1_001)
        runCurrent()
        assertEquals(2, api.connections)
        assertEquals(2, api.requests.count { it.channel == "workspaces:snapshot" })
        assertEquals(Connection.Online, store.state.value.connection)
        assertEquals(setOf("task-minimal"), store.state.value.tasks.keys)
    }

    @Test
    fun `keeps changes that arrive while the snapshot is loading`() = runTest {
        val gate = CompletableDeferred<Unit>()
        api.respond = { gate.await(); Contract.response("snapshot") }
        val store = store()
        api.send("task:updated", updated)
        api.send("task:deleted", JsonPrimitive("task-minimal"))
        runCurrent()
        gate.complete(Unit)
        runCurrent()
        assertEquals(setOf("task-gate"), store.state.value.tasks.keys)
    }

    @Test
    fun `a workspace selected on another client wins over an older snapshot`() = runTest {
        val gate = CompletableDeferred<Unit>()
        api.respond = { gate.await(); Contract.response("snapshot") }
        val store = store()
        val second = AnvilJson.parseToJsonElement("""{"id":"6f9619ff-8b86-4d01-b42d-00cf4fc964ff","name":"Client work","createdAt":1}""")
        api.send("workspaces:selected", Contract.response("snapshot").with("workspace" to second, "tasks" to AnvilJson.parseToJsonElement("[]")))
        runCurrent()
        gate.complete(Unit)
        runCurrent()
        assertEquals("6f9619ff-8b86-4d01-b42d-00cf4fc964ff", store.state.value.workspace?.id)
        assertEquals(emptyMap<String, Task>(), store.state.value.tasks)
    }

    @Test
    fun `waits for a starting server and reports unreadable data`() = runTest {
        api.ready = false
        val store = store()
        assertEquals(Connection.Offline("Anvil is still starting."), store.state.value.connection)
        api.ready = true
        api.respond = { AnvilJson.parseToJsonElement("{}") }
        advanceTimeBy(1_001)
        runCurrent()
        assertTrue((store.state.value.connection as Connection.Offline).message.contains("Update the app"))
    }

    private fun respondWithOutput(page: String = "output page") {
        api.respond = {
            when (it.channel) {
                "workspaces:snapshot" -> Contract.response("snapshot")
                "tasks:events-page" -> Contract.response(page)
                else -> JsonNull
            }
        }
    }

    @Test
    fun `follows the open task and refetches it after reconnecting`() = runTest {
        respondWithOutput()
        val store = store()
        store.openTask("task-minimal")
        runCurrent()
        api.send("task:event", Contract.event("task:event"))
        runCurrent()
        assertEquals(listOf(1L, 2L, 3L), store.output.output.value?.events?.map { it.sequence })

        api.drop()
        advanceTimeBy(1_001)
        runCurrent()
        assertEquals(2, api.requests.count { it.channel == "tasks:events-page" })
        assertEquals(listOf(1L, 2L), store.output.output.value?.events?.map { it.sequence })
    }

    @Test
    fun `clears output that a restore rewound`() = runTest {
        respondWithOutput()
        val store = store()
        store.openTask("task-minimal")
        runCurrent()
        respondWithOutput("empty output page")
        api.send("task:rewound", Contract.event("task:rewound"))
        runCurrent()
        assertEquals(true, store.output.output.value?.loaded)
        assertEquals(emptyList<Any>(), store.output.output.value?.events)
    }

    @Test
    fun `keeps shown output when a page fails and allows a retry`() = runTest {
        respondWithOutput()
        val store = store()
        store.openTask("task-minimal")
        runCurrent()
        api.respond = { throw RpcException("Task not found", 500) }
        store.output.load(HistoryDirection.Older)
        runCurrent()
        val failed = store.output.output.value!!
        assertEquals("Task not found", failed.error)
        assertEquals(2, failed.events.size)
        respondWithOutput("empty output page")
        store.output.load(HistoryDirection.Older)
        runCurrent()
        assertNull(store.output.output.value?.error)
    }

    @Test
    fun `refuses to answer a question that has changed`() = runTest {
        respondWithOutput()
        val store = store()
        api.send("task:updated", updated)
        runCurrent()
        val shown = openGate(store.state.value.tasks.getValue("task-gate"))!!
        api.send("task:updated", updated.with("endedAt" to JsonPrimitive(1765000099999)))
        runCurrent()
        assertThrows(OutdatedGateException::class.java) { runBlocking { store.answerGate(shown, GateReply.Approve) } }
        assertEquals(0, api.requests.count { it.channel == "tasks:steer" })

        val latest = openGate(store.state.value.tasks.getValue("task-gate"))!!
        store.answerGate(latest, GateReply.Approve)
        assertEquals(1, api.requests.count { it.channel == "tasks:steer" })
    }

    @Test
    fun `marks a finished task as seen once`() = runTest {
        respondWithOutput()
        val store = store()
        api.send("task:updated", updated.with("status" to JsonPrimitive("succeeded")))
        runCurrent()
        store.openTask("task-gate")
        store.openTask("task-minimal")
        runCurrent()
        assertEquals(1, api.requests.count { it.channel == "tasks:triage" })
    }

    @Test
    fun `backs off up to fifteen seconds`() {
        assertEquals(listOf(1_000L, 2_000L, 4_000L, 8_000L, 15_000L, 15_000L), (0..5).map(::reconnectDelay))
    }
}
