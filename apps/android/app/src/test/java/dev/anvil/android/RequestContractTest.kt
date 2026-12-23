package dev.anvil.android

import dev.anvil.android.net.Rpc
import dev.anvil.android.net.RpcRequest
import dev.anvil.android.protocol.AnvilJson
import dev.anvil.android.protocol.GateReply
import dev.anvil.android.protocol.NewTask
import dev.anvil.android.protocol.Task
import dev.anvil.android.protocol.openGate
import kotlinx.serialization.json.decodeFromJsonElement
import kotlinx.serialization.json.jsonPrimitive
import org.junit.Assert.assertEquals
import org.junit.Assert.assertThrows
import org.junit.Test

class RequestContractTest {
    private val gate = openGate(AnvilJson.decodeFromJsonElement<Task>(Contract.event("task:updated")))!!
    private val question = gate.copy(approval = false)
    private val task = NewTask("default", "project-1", "codex", "Add retries", "gpt-5", "high", "worktree", "refs/remotes/origin/main")

    private val built: Map<String, RpcRequest> = mapOf(
        "snapshot" to Rpc.snapshot(),
        "select workspace" to Rpc.selectWorkspace("default"),
        "latest output" to Rpc.eventsPage("task-1"),
        "older output" to Rpc.eventsPage("task-1", before = 40),
        "newer output" to Rpc.eventsPage("task-1", after = 90),
        "mark seen" to Rpc.markSeen("task-1", 1765000060000),
        "steer" to Rpc.reply("task-1", "Use HTTPS", queue = false),
        "queue" to Rpc.reply("task-1", "Then add docs", queue = true),
        "approve gate" to Rpc.answerGate(gate, GateReply.Approve),
        "revise gate" to Rpc.answerGate(gate, GateReply.Revise(" Retry five times ")),
        "stop at gate" to Rpc.answerGate(gate, GateReply.Stop),
        "answer question" to Rpc.answerGate(question, GateReply.Answer("The staging bucket")),
        "cancel" to Rpc.cancel("task-1"),
        "diff" to Rpc.diff("task-1"),
        "ship and push" to Rpc.ship("task-1", push = true),
        "ship without pushing" to Rpc.ship("task-1", push = false),
        "agents" to Rpc.agents(),
        "models" to Rpc.models("codex", "default"),
        "git status" to Rpc.gitStatus("project-1"),
        "branches" to Rpc.branches("project-1"),
        "start in a worktree" to Rpc.start(task),
        "start in the checkout" to Rpc.start(
            task.copy(agentId = "antigravity", model = "gemini", reasoningEffort = null, checkoutMode = "local", startBase = null),
        ),
    )

    @Test
    fun `builds exactly the requests checked against the server`() {
        assertEquals(Contract.requests.map { it.getValue("name").jsonPrimitive.content }.toSet(), built.keys)
        for ((name, request) in built) {
            val sample = Contract.request(name)
            assertEquals(name, sample.getValue("channel").jsonPrimitive.content, request.channel)
            assertEquals(name, sample["input"], request.input)
        }
    }

    @Test
    fun `refuses replies that do not fit the gate`() {
        assertThrows(IllegalArgumentException::class.java) { Rpc.answerGate(gate, GateReply.Answer("Yes")) }
        assertThrows(IllegalArgumentException::class.java) { Rpc.answerGate(question, GateReply.Approve) }
        assertThrows(IllegalArgumentException::class.java) { Rpc.answerGate(gate, GateReply.Revise("  ")) }
    }
}
