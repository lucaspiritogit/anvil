package dev.anvil.android.ui

import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.consumeWindowInsets
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Button
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Scaffold
import androidx.compose.material3.Text
import androidx.compose.material3.TopAppBar
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import dev.anvil.android.R
import dev.anvil.android.protocol.Agent
import dev.anvil.android.protocol.ModelCatalogue
import dev.anvil.android.protocol.reasoningEffort
import dev.anvil.android.protocol.reasoningOptions
import dev.anvil.android.protocol.savedModel
import dev.anvil.android.state.Connection
import dev.anvil.android.state.Session
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.launch

@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun NewTaskScreen(session: Session, onBack: () -> Unit, onStarted: (String) -> Unit) {
    val store = session.store
    val state by store.state.collectAsStateWithLifecycle()
    val composer = state.preferences.composer
    val scope = rememberCoroutineScope()
    var chosenProject by rememberSaveable(state.workspace?.id) { mutableStateOf(state.preferences.lastProjectId) }
    var chosenAgent by rememberSaveable(state.workspace?.id) { mutableStateOf(composer.agentId) }
    var chosenModel by rememberSaveable(state.workspace?.id, chosenAgent) { mutableStateOf<String?>(null) }
    var prompt by rememberSaveable { mutableStateOf("") }
    var agents by remember { mutableStateOf<List<Agent>>(emptyList()) }
    var catalogue by remember { mutableStateOf<ModelCatalogue?>(null) }
    var attempt by remember { mutableIntStateOf(0) }
    var loadError by remember { mutableStateOf<String?>(null) }
    var error by remember { mutableStateOf<String?>(null) }
    var busy by remember { mutableStateOf(false) }
    val online = state.connection == Connection.Online

    val project = state.projects.find { it.id == chosenProject } ?: state.projects.firstOrNull()
    val agent = agents.find { it.id == chosenAgent } ?: agents.firstOrNull()
    val models = catalogue?.takeIf { it.agentId == agent?.id }
    val model = agent?.let { chosenModel ?: savedModel(composer, it.id).ifEmpty { models?.models?.firstOrNull().orEmpty() } }.orEmpty()
    var chosenEffort by rememberSaveable(state.workspace?.id, agent?.id, model) { mutableStateOf<String?>(null) }
    val efforts = reasoningOptions(models, model)
    val effort = agent?.let { reasoningEffort(composer, models, it.id, model, chosenEffort) }

    LaunchedEffect(online, attempt) {
        if (!online) return@LaunchedEffect
        try {
            loadError = null
            agents = store.agents()
        } catch (cause: CancellationException) {
            throw cause
        } catch (cause: Exception) {
            loadError = cause.message
        }
    }
    LaunchedEffect(online, agent?.id, state.workspace?.id, attempt) {
        if (!online || agent == null) return@LaunchedEffect
        try {
            loadError = null
            catalogue = null
            catalogue = store.models(agent.id)
        } catch (cause: CancellationException) {
            throw cause
        } catch (cause: Exception) {
            loadError = cause.message
        }
    }

    Scaffold(
        topBar = {
            TopAppBar(
                navigationIcon = { BackButton(onBack) },
                title = { Text("New task", style = MaterialTheme.typography.titleLarge) },
            )
        },
    ) { padding ->
        Column(Modifier.padding(padding).consumeWindowInsets(padding).imePadding().fillMaxSize()) {
            ConnectionNotice(state.connection, store::retryNow)
            loadError?.let { ErrorNotice(it, action = "Retry" to { attempt++ }) }
            error?.let { ErrorNotice(it, action = "Dismiss" to { error = null }) }
            Column(
                Modifier.weight(1f).verticalScroll(rememberScrollState()).padding(16.dp),
                verticalArrangement = Arrangement.spacedBy(14.dp),
            ) {
                if (state.loaded && state.projects.isEmpty()) Text("This workspace has no projects. Add one in Anvil on your computer first.", color = Anvil.colors.warn)
                OutlinedTextField(
                    value = prompt,
                    onValueChange = { prompt = it },
                    label = { Text("What should the agent do?") },
                    enabled = !busy,
                    modifier = Modifier.fillMaxWidth().heightIn(min = 160.dp),
                )
                Picker("Project", project?.name.orEmpty(), state.projects.map { it.id to it.name }, enabled = !busy) { chosenProject = it }
                Picker("Agent", agent?.label.orEmpty(), agents.map { it.id to it.label }, enabled = !busy) { chosenAgent = it }
                Picker(
                    label = "Model",
                    value = if (model.isEmpty() && models == null && agent != null && loadError == null) "Loading…" else models?.label(model) ?: model,
                    options = (listOf(model) + models?.models.orEmpty()).filter { it.isNotEmpty() }.distinct().map { it to (models?.label(it) ?: it) },
                    enabled = !busy,
                    note = models?.error,
                ) { chosenModel = it }
                if (efforts.isNotEmpty()) Picker(
                    label = "Thinking",
                    value = efforts.find { it.id == effort }?.label.orEmpty(),
                    options = efforts.map { it.id to it.label },
                    enabled = !busy,
                ) {
                    chosenModel = model
                    chosenEffort = it
                }
                Text(
                    if (agent?.localOnly == true) "${agent.label} works directly in the project checkout on your computer, not in a separate worktree."
                    else "The task runs in its own worktree, so your checkout stays untouched.",
                    style = MaterialTheme.typography.bodySmall,
                    color = if (agent?.localOnly == true) Anvil.colors.warn else Anvil.colors.dim,
                )
            }
            Button(
                onClick = {
                    if (busy || project == null || agent == null) return@Button
                    busy = true
                    error = null
                    scope.launch {
                        try {
                            onStarted(store.startTask(project.id, agent, model, effort, prompt.trim()).id)
                        } catch (cause: CancellationException) {
                            throw cause
                        } catch (cause: Exception) {
                            error = cause.message ?: "Could not start the task."
                        } finally {
                            busy = false
                        }
                    }
                },
                enabled = online && !busy && project != null && agent != null && models != null && model.isNotEmpty() && prompt.isNotBlank(),
                modifier = Modifier.fillMaxWidth().padding(16.dp),
            ) { Text(if (busy) "Starting…" else "Start task") }
        }
    }
}

@Composable
private fun Picker(
    label: String,
    value: String,
    options: List<Pair<String, String>>,
    enabled: Boolean,
    note: String? = null,
    onChoose: (String) -> Unit,
) {
    var open by remember { mutableStateOf(false) }
    Box {
        OutlinedTextField(
            value = value,
            onValueChange = {},
            readOnly = true,
            enabled = enabled,
            singleLine = true,
            label = { Text(label) },
            supportingText = note?.let { { Text(it, color = Anvil.colors.warn) } },
            trailingIcon = { Icon(painterResource(R.drawable.ic_expand), contentDescription = null) },
            modifier = Modifier.fillMaxWidth().clearAndSetSemantics {},
        )
        Box(
            Modifier
                .matchParentSize()
                .clickable(enabled = enabled && options.isNotEmpty(), role = Role.DropdownList) { open = true }
                .semantics { contentDescription = "$label: $value" },
        )
        DropdownMenu(expanded = open, onDismissRequest = { open = false }) {
            options.forEach { (id, name) ->
                DropdownMenuItem(
                    text = { Text(name, maxLines = 1, overflow = TextOverflow.Ellipsis) },
                    onClick = { open = false; onChoose(id) },
                )
            }
        }
    }
}
