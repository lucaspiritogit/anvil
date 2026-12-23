package dev.anvil.android.ui

import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.ExtendedFloatingActionButton
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Scaffold
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.TopAppBar
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import dev.anvil.android.R
import dev.anvil.android.protocol.Project
import dev.anvil.android.protocol.Task
import dev.anvil.android.protocol.TaskGroup
import dev.anvil.android.protocol.Workspace
import dev.anvil.android.protocol.groupTasks
import dev.anvil.android.protocol.taskStatusKind
import dev.anvil.android.protocol.taskStatusLabel
import dev.anvil.android.state.Connection
import dev.anvil.android.state.Session
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.launch

@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun TaskListScreen(session: Session, onChangeServer: () -> Unit, onOpenTask: (String) -> Unit, onNewTask: () -> Unit) {
    val state by session.store.state.collectAsStateWithLifecycle()
    val scope = rememberCoroutineScope()
    var choosing by remember { mutableStateOf(false) }
    var menu by remember { mutableStateOf(false) }
    var switchingTo by remember { mutableStateOf<Workspace?>(null) }
    var error by remember { mutableStateOf<String?>(null) }
    var archivedShown by rememberSaveable { mutableStateOf(false) }

    switchingTo?.let { target ->
        AlertDialog(
            onDismissRequest = { switchingTo = null },
            title = { Text("Switch to ${target.name}?") },
            text = { Text("Anvil has one active workspace, so this also switches it on your desktop and in any open browser.") },
            confirmButton = {
                TextButton(onClick = {
                    switchingTo = null
                    error = null
                    scope.launch {
                        try {
                            session.store.selectWorkspace(target.id)
                        } catch (cause: CancellationException) {
                            throw cause
                        } catch (cause: Exception) {
                            error = cause.message
                        }
                    }
                }) { Text("Switch everywhere") }
            },
            dismissButton = { TextButton(onClick = { switchingTo = null }) { Text("Cancel") } },
        )
    }

    Scaffold(
        topBar = {
            TopAppBar(
                title = {
                    Box {
                        Row(
                            verticalAlignment = Alignment.CenterVertically,
                            modifier = Modifier.clickable(enabled = state.workspaces.size > 1, onClickLabel = "Switch workspace") { choosing = true },
                        ) {
                            Text(
                                state.workspace?.name ?: "Anvil",
                                style = MaterialTheme.typography.titleLarge,
                                maxLines = 1,
                                overflow = TextOverflow.Ellipsis,
                                modifier = Modifier.weight(1f, fill = false),
                            )
                            if (state.workspaces.size > 1) Icon(painterResource(R.drawable.ic_expand), contentDescription = null, tint = Anvil.colors.dim)
                        }
                        DropdownMenu(expanded = choosing, onDismissRequest = { choosing = false }) {
                            state.workspaces.forEach { workspace ->
                                DropdownMenuItem(
                                    text = { Text(workspace.name) },
                                    enabled = workspace.id != state.workspace?.id,
                                    onClick = { choosing = false; switchingTo = workspace },
                                )
                            }
                        }
                    }
                },
                actions = {
                    Box {
                        IconButton(onClick = { menu = true }) { Icon(painterResource(R.drawable.ic_more), contentDescription = "More") }
                        DropdownMenu(expanded = menu, onDismissRequest = { menu = false }) {
                            DropdownMenuItem(
                                text = {
                                    Column {
                                        Text("Change server")
                                        Text(session.address, style = MaterialTheme.typography.bodySmall, color = Anvil.colors.dim)
                                    }
                                },
                                onClick = { menu = false; onChangeServer() },
                            )
                        }
                    }
                },
            )
        },
        floatingActionButton = {
            if (state.loaded) ExtendedFloatingActionButton(
                onClick = onNewTask,
                icon = { Icon(painterResource(R.drawable.ic_add), contentDescription = "New task") },
                text = { Text("New task") },
            )
        },
    ) { padding ->
        Column(Modifier.padding(padding).fillMaxSize()) {
            ConnectionNotice(state.connection, session.store::retryNow)
            error?.let { ErrorNotice(it, action = "Dismiss" to { error = null }) }
            when {
                !state.loaded -> Box(Modifier.fillMaxSize(), contentAlignment = Alignment.Center) {
                    if (state.connection !is Connection.Offline) CircularProgressIndicator()
                }
                state.tasks.isEmpty() -> Column(Modifier.padding(24.dp), verticalArrangement = Arrangement.spacedBy(6.dp)) {
                    Text("No tasks yet", style = MaterialTheme.typography.titleLarge)
                    Text("Tasks you start in this workspace show up here.", color = Anvil.colors.dim)
                }
                else -> TaskList(state.tasks, state.projects, archivedShown, onToggleArchived = { archivedShown = !archivedShown }, onOpenTask)
            }
        }
    }
}

@Composable
private fun TaskList(
    tasks: Map<String, Task>,
    projects: List<Project>,
    archivedShown: Boolean,
    onToggleArchived: () -> Unit,
    onOpenTask: (String) -> Unit,
) {
    val groups = remember(tasks) { groupTasks(tasks.values) }
    val projectNames = remember(projects) { projects.associate { it.id to it.name } }
    LazyColumn(contentPadding = PaddingValues(bottom = 96.dp), modifier = Modifier.fillMaxSize()) {
        groups.forEach { (group, entries) ->
            val archived = group == TaskGroup.Archived
            item(key = group.name) {
                Row(
                    modifier = Modifier
                        .fillMaxWidth()
                        .then(if (archived) Modifier.clickable(onClick = onToggleArchived) else Modifier)
                        .padding(start = 16.dp, end = 16.dp, top = 20.dp, bottom = 6.dp)
                        .semantics { heading() },
                ) {
                    Text("${group.label}  ${entries.size}", style = MaterialTheme.typography.bodySmall, color = Anvil.colors.dim, modifier = Modifier.weight(1f))
                    if (archived) Text(if (archivedShown) "Hide" else "Show", style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.primary)
                }
            }
            if (!archived || archivedShown) {
                items(entries, key = { it.id }) { task ->
                    TaskRow(task, projectNames[task.projectId], task.parentTaskId?.let { tasks[it]?.title }) { onOpenTask(task.id) }
                }
            }
        }
    }
}

@Composable
fun TaskRow(task: Task, projectName: String?, parentTitle: String?, onClick: () -> Unit) {
    val color = statusColor(taskStatusKind(task))
    Row(
        modifier = Modifier
            .fillMaxWidth()
            .clickable(onClick = onClick)
            .padding(horizontal = 16.dp, vertical = 10.dp),
        horizontalArrangement = Arrangement.spacedBy(12.dp),
    ) {
        Box(Modifier.padding(top = 6.dp).size(8.dp).background(color, CircleShape))
        Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(2.dp)) {
            Text(task.title, style = MaterialTheme.typography.titleMedium, maxLines = 2, overflow = TextOverflow.Ellipsis)
            Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                Text(taskStatusLabel(task), style = MaterialTheme.typography.bodySmall, color = color)
                Text(
                    listOfNotNull(projectName, if (task.isSession) "Session" else parentTitle?.let { "in $it" }).joinToString(" · "),
                    style = MaterialTheme.typography.bodySmall,
                    color = Anvil.colors.dim,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                )
            }
        }
        if (task.filesChanged > 0) {
            Column(horizontalAlignment = Alignment.End) {
                Text("+${task.additions}", style = MaterialTheme.typography.bodySmall, color = Anvil.colors.ok, fontFamily = Anvil.mono)
                Text("−${task.deletions}", style = MaterialTheme.typography.bodySmall, color = Anvil.colors.danger, fontFamily = Anvil.mono)
            }
        }
    }
}
