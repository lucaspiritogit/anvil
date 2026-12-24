package dev.anvil.android.protocol

import kotlinx.serialization.Serializable
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonPrimitive

@Serializable
data class Agent(val id: String, val label: String, val executionProtocol: String? = null) {
    val localOnly: Boolean get() = executionProtocol == "antigravity-cli"
}

@Serializable
data class ModelDisplay(val name: String? = null)

@Serializable
data class ReasoningOption(val id: String, val level: String? = null) {
    val label: String get() = level ?: id
}

@Serializable
data class ModelReasoning(val options: List<ReasoningOption> = emptyList(), val default: String? = null)

@Serializable
data class ModelCatalogue(
    val agentId: String,
    val models: List<String>,
    val displayByModel: Map<String, ModelDisplay> = emptyMap(),
    val reasoningByModel: Map<String, ModelReasoning> = emptyMap(),
    val error: String? = null,
) {
    fun label(model: String): String = displayByModel[model]?.name?.takeIf { it.isNotBlank() } ?: model
}

@Serializable
data class WorktreeBase(val name: String, val ref: String)

@Serializable
data class ProjectBranches(
    val currentBranch: String? = null,
    val defaultBranch: String? = null,
    val defaultWorktreeBase: WorktreeBase? = null,
)

@Serializable
data class ProjectGitStatus(val isRepository: Boolean, val gitAvailable: Boolean, val pathExists: Boolean)

data class NewTask(
    val workspaceId: String,
    val projectId: String,
    val agentId: String,
    val prompt: String,
    val model: String,
    val reasoningEffort: String?,
    val checkoutMode: String,
    val startBase: String?,
)

fun savedModel(preferences: ComposerPreferences, agentId: String): String =
    preferences.modelsByAgent[agentId]?.trim().orEmpty()

fun reasoningOptions(catalogue: ModelCatalogue?, model: String): List<ReasoningOption> =
    catalogue?.takeIf { it.error == null }?.reasoningByModel?.get(model)?.options.orEmpty()

fun reasoningEffort(
    preferences: ComposerPreferences,
    catalogue: ModelCatalogue?,
    agentId: String,
    model: String,
    chosen: String? = null,
): String? {
    val ids = reasoningOptions(catalogue, model).map { it.id }
    val saved = preferences.reasoningByAgentModel[JsonArray(listOf(JsonPrimitive(agentId), JsonPrimitive(model))).toString()]
    val default = catalogue?.reasoningByModel?.get(model)?.default
    return listOf(chosen, saved, default).firstOrNull { it in ids } ?: ids.firstOrNull()
}
