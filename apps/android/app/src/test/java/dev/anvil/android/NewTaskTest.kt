package dev.anvil.android

import dev.anvil.android.protocol.AnvilJson
import dev.anvil.android.protocol.ComposerPreferences
import dev.anvil.android.protocol.ModelCatalogue
import dev.anvil.android.protocol.reasoningEffort
import dev.anvil.android.protocol.reasoningOptions
import dev.anvil.android.protocol.savedModel
import dev.anvil.android.state.AnvilStore
import dev.anvil.android.state.ProjectUnavailableException
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import kotlinx.serialization.json.decodeFromJsonElement
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertThrows
import org.junit.Assert.assertTrue
import org.junit.Test

@OptIn(ExperimentalCoroutinesApi::class)
class NewTaskTest {
    private val catalogue = AnvilJson.decodeFromJsonElement<ModelCatalogue>(Contract.response("models"))
    private var gitStatus = "git status"
    private val api = FakeApi().apply {
        respond = {
            when (it.channel) {
                "workspaces:snapshot" -> Contract.response("snapshot")
                "agents:list" -> Contract.response("agents")
                "agents:models" -> Contract.response("models")
                "projects:git-status" -> Contract.response(gitStatus)
                "projects:branches" -> Contract.response("branches")
                "tasks:start" -> Contract.response("started task")
                else -> error(it.channel)
            }
        }
    }

    private fun TestScope.store() = AnvilStore(api, backgroundScope).also {
        it.start()
        runCurrent()
    }

    @Test
    fun `starts from the same base, model and effort as the desktop app`() = runTest {
        val store = store()
        val codex = store.agents().first()
        val effort = reasoningEffort(store.state.value.preferences.composer, store.models(codex.id), codex.id, "gpt-5")
        val task = store.startTask("project-1", codex, "gpt-5", effort, "Add retries")
        assertTrue(task.id in store.state.value.tasks)
        assertEquals(Contract.request("start in a worktree")["input"], api.requests.last().input)
    }

    @Test
    fun `runs agents without worktree support in the checkout`() = runTest {
        val store = store()
        store.startTask("project-1", store.agents().last(), "gemini", null, "Add retries")
        assertEquals(Contract.request("start in the checkout")["input"], api.requests.last().input)
    }

    @Test
    fun `does not turn a folder into a repository`() = runTest {
        val store = store()
        val codex = store.agents().first()
        gitStatus = "not a repository"
        assertThrows(ProjectUnavailableException::class.java) { runBlocking { store.startTask("project-1", codex, "gpt-5", null, "Hi") } }
        assertEquals(0, api.requests.count { it.channel == "tasks:start" })
    }

    @Test
    fun `prefers the effort chosen on the phone while the model offers it`() {
        val saved = ComposerPreferences("codex", reasoningByAgentModel = mapOf("[\"codex\",\"gpt-5\"]" to "high"))
        assertEquals("low", reasoningEffort(saved, catalogue, "codex", "gpt-5", chosen = "low"))
        assertEquals("high", reasoningEffort(saved, catalogue, "codex", "gpt-5", chosen = "medium"))
        assertEquals("medium", reasoningEffort(saved, catalogue, "codex", "gpt-5-mini", chosen = "high"))
    }

    @Test
    fun `lists the efforts of the selected model`() {
        assertEquals(listOf("low", "high"), reasoningOptions(catalogue, "gpt-5").map { it.label })
        assertEquals(listOf("low", "medium"), reasoningOptions(catalogue, "gpt-5-mini").map { it.label })
        assertTrue(reasoningOptions(catalogue, "unknown").isEmpty())
        assertTrue(reasoningOptions(catalogue.copy(error = "offline"), "gpt-5").isEmpty())
        assertTrue(reasoningOptions(null, "gpt-5").isEmpty())
    }

    @Test
    fun `uses only efforts the model offers`() {
        val saved = ComposerPreferences("codex", mapOf("codex" to " gpt-5 "), mapOf("[\"codex\",\"gpt-5-mini\"]" to "high"))
        assertEquals("gpt-5", savedModel(saved, "codex"))
        assertEquals("medium", reasoningEffort(saved, catalogue, "codex", "gpt-5-mini"))
        assertEquals("low", reasoningEffort(saved, catalogue, "codex", "gpt-5"))
        assertNull(reasoningEffort(saved, catalogue, "codex", "unknown"))
        assertNull(reasoningEffort(saved, catalogue.copy(error = "offline"), "codex", "gpt-5"))
    }
}
