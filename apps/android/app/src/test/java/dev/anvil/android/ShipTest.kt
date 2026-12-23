package dev.anvil.android

import dev.anvil.android.net.ConnectionException
import dev.anvil.android.protocol.AnvilJson
import dev.anvil.android.protocol.Task
import dev.anvil.android.protocol.TaskDiff
import dev.anvil.android.protocol.canShip
import dev.anvil.android.protocol.diffRevision
import dev.anvil.android.protocol.hasDiff
import dev.anvil.android.protocol.parsePatch
import dev.anvil.android.state.AnvilStore
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.decodeFromJsonElement
import kotlinx.serialization.json.jsonObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertTrue
import org.junit.Test

@OptIn(ExperimentalCoroutinesApi::class)
class ShipTest {
    private val base = AnvilJson.decodeFromJsonElement<Task>(Contract.event("task:updated")).copy(factoryRun = null)
    private val reviewable = base.copy(status = "succeeded", deliveryStatus = "reviewable")
    private var ship: suspend () -> JsonElement = { JsonNull }
    private val api = FakeApi().apply {
        respond = {
            when (it.channel) {
                "workspaces:snapshot" -> Contract.response("snapshot")
                "projects:branches" -> Contract.response("branches")
                "tasks:diff" -> Contract.response("diff")
                "tasks:ship" -> ship()
                else -> error(it.channel)
            }
        }
    }

    private fun TestScope.store() = AnvilStore(api, backgroundScope).also {
        it.start()
        runCurrent()
    }

    private fun update(deliveryStatus: String) = api.send(
        "task:updated",
        JsonObject(Contract.event("task:updated").jsonObject + ("deliveryStatus" to JsonPrimitive(deliveryStatus))),
    )

    @Test
    fun `offers the diff and shipping only when they are ready`() {
        assertTrue(hasDiff(reviewable) && canShip(reviewable))
        assertFalse(canShip(reviewable.copy(status = "running")))
        assertFalse(canShip(reviewable.copy(settledAt = 1)))
        assertFalse(canShip(reviewable.copy(deliveryStatus = "approved")))
        assertFalse(hasDiff(base))
        assertTrue(hasDiff(base.copy(status = "running")))
        assertFalse(hasDiff(base.copy(status = "running", checkoutMode = "local")))
        assertTrue(hasDiff(base.copy(status = "running", checkoutMode = "local", reviewPaths = listOf("a.ts"))))
        assertNotEquals(diffRevision(reviewable), diffRevision(reviewable.copy(headCommit = "3333")))
    }

    @Test
    fun `loads the diff and names the branch it ships to`() = runTest {
        val store = store()
        val diff: TaskDiff = store.diff("task-1")
        assertEquals("a.ts", parsePatch(diff.patch).single().path)
        val project = store.state.value.projects.single()
        assertEquals("develop", store.shipTarget(reviewable, project))
        assertEquals("main", store.shipTarget(reviewable, project.copy(shipBranch = null)))
        assertEquals("topic", store.shipTarget(reviewable.copy(checkoutMode = "local"), project))
    }

    @Test
    fun `ships once and reports a failure`() = runTest {
        val answer = CompletableDeferred<JsonElement>()
        ship = { answer.await() }
        val store = store()
        store.ship("task-gate", push = false)
        store.ship("task-gate", push = true)
        runCurrent()
        assertEquals(setOf("task-gate"), store.state.value.shipping)
        assertEquals(listOf(Contract.request("ship without pushing")["input"]!!.jsonObject["push"]), api.requests.filter { it.channel == "tasks:ship" }.map { it.input!!.jsonObject["push"] })

        answer.completeExceptionally(ConnectionException("The connection dropped."))
        runCurrent()
        assertEquals(emptySet<String>(), store.state.value.shipping)
        assertEquals("The connection dropped.", store.state.value.shipErrors["task-gate"])
        store.dismissShipError("task-gate")
        assertEquals(emptyMap<String, String>(), store.state.value.shipErrors)
    }

    @Test
    fun `trusts the task over a lost ship reply`() = runTest {
        val answer = CompletableDeferred<JsonElement>()
        ship = { answer.await() }
        val store = store()
        store.ship("task-gate", push = true)
        runCurrent()
        update("approved")
        runCurrent()
        assertEquals(emptySet<String>(), store.state.value.shipping)
        answer.completeExceptionally(ConnectionException("The connection dropped."))
        runCurrent()
        assertEquals(emptyMap<String, String>(), store.state.value.shipErrors)
    }
}
