package dev.anvil.android.ui

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.consumeWindowInsets
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Button
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.FilledTonalButton
import androidx.compose.material3.FilterChip
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Scaffold
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.TopAppBar
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.derivedStateOf
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.runtime.snapshotFlow
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import dev.anvil.android.protocol.HistoryDirection
import dev.anvil.android.protocol.OpenGate
import dev.anvil.android.protocol.OutputRow
import dev.anvil.android.protocol.Task
import dev.anvil.android.protocol.TaskOutput
import dev.anvil.android.protocol.canReply
import dev.anvil.android.protocol.hasDiff
import dev.anvil.android.protocol.openGate
import dev.anvil.android.protocol.outputRows
import dev.anvil.android.protocol.taskStatusKind
import dev.anvil.android.protocol.taskStatusLabel
import dev.anvil.android.state.Connection
import dev.anvil.android.state.Session
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.flow.filter
import kotlinx.coroutines.launch

@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun TaskScreen(
    session: Session,
    task: Task,
    onBack: () -> Unit,
    onOpenTask: (String) -> Unit,
    onReview: () -> Unit,
) {
    val store = session.store
    val state by store.state.collectAsStateWithLifecycle()
    val output by store.output.output.collectAsStateWithLifecycle()
    val scope = rememberCoroutineScope()
    var busy by remember { mutableStateOf(false) }
    var error by remember { mutableStateOf<String?>(null) }
    var stopping by remember { mutableStateOf(false) }
    val gate = remember(task) { openGate(task) }
    val online = state.connection == Connection.Online

    fun act(action: suspend () -> Unit) {
        if (busy) return
        busy = true
        error = null
        scope.launch {
            try {
                action()
            } catch (cause: CancellationException) {
                throw cause
            } catch (cause: Exception) {
                error = cause.message ?: "Anvil could not do that."
            } finally {
                busy = false
            }
        }
    }

    if (stopping) AlertDialog(
        onDismissRequest = { stopping = false },
        title = { Text("Stop this task?") },
        text = { Text("The agent stops where it is. You can send a message to continue.") },
        confirmButton = {
            TextButton(onClick = {
                stopping = false
                act { store.cancel(task.id) }
            }) { Text("Stop", color = Anvil.colors.danger) }
        },
        dismissButton = { TextButton(onClick = { stopping = false }) { Text("Keep running") } },
    )

    Scaffold(
        topBar = {
            TopAppBar(
                navigationIcon = { BackButton(onBack) },
                title = { Text(task.title, style = MaterialTheme.typography.titleLarge, maxLines = 1, overflow = TextOverflow.Ellipsis) },
                actions = {
                    if (hasDiff(task)) TextButton(onClick = onReview) { Text("Changes") }
                    if (task.status == "running") TextButton(onClick = { stopping = true }, enabled = online && !busy) {
                        Text("Stop", color = Anvil.colors.danger)
                    }
                },
            )
        },
    ) { padding ->
        Column(Modifier.padding(padding).consumeWindowInsets(padding).imePadding().fillMaxSize()) {
            TaskFacts(task, state.projects.find { it.id == task.projectId }?.name)
            HorizontalDivider(color = Anvil.colors.line)
            ConnectionNotice(state.connection, store::retryNow)
            (task.error ?: task.deliveryError)?.let { ErrorNotice(it) }
            error?.let { ErrorNotice(it, action = "Dismiss" to { error = null }) }
            ChildRuns(state.tasks.values.filter { it.parentTaskId == task.id && it.settledAt == null }, onOpenTask)
            Box(Modifier.weight(1f)) {
                output?.takeIf { it.taskId == task.id }?.let { current ->
                    OutputList(
                        output = current,
                        task = task,
                        onLoad = store.output::load,
                        gate = gate?.let { open -> { GateCard(open, busy || !online) { reply -> act { store.answerGate(open, reply) } } } },
                        openGate = gate,
                    )
                }
            }
            if (canReply(task)) Composer(task, busy = busy, enabled = online) { message, queue, onSent ->
                act {
                    store.reply(task.id, message, queue)
                    onSent()
                }
            }
        }
    }
}

@Composable
private fun TaskFacts(task: Task, projectName: String?) {
    Column(Modifier.padding(start = 16.dp, end = 16.dp, bottom = 10.dp), verticalArrangement = Arrangement.spacedBy(2.dp)) {
        Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            Text(taskStatusLabel(task), style = MaterialTheme.typography.bodySmall, color = statusColor(taskStatusKind(task)))
            Text(
                listOfNotNull(projectName ?: "No project", task.agentLabel, task.model).joinToString(" · "),
                style = MaterialTheme.typography.bodySmall,
                color = Anvil.colors.dim,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
            )
        }
        task.branchName?.let {
            Text(it, style = MaterialTheme.typography.bodySmall, fontFamily = Anvil.mono, color = Anvil.colors.dim, maxLines = 1, overflow = TextOverflow.MiddleEllipsis)
        }
    }
}

@Composable
private fun ChildRuns(runs: List<Task>, onOpenTask: (String) -> Unit) {
    if (runs.isEmpty()) return
    Column(Modifier.background(MaterialTheme.colorScheme.surfaceContainerLow)) {
        runs.sortedByDescending { it.startedAt }.take(3).forEach { run -> TaskRow(run, null, null) { onOpenTask(run.id) } }
        HorizontalDivider(color = Anvil.colors.line)
    }
}

@Composable
private fun OutputList(
    output: TaskOutput,
    task: Task,
    onLoad: (HistoryDirection) -> Unit,
    openGate: OpenGate?,
    gate: (@Composable () -> Unit)?,
) {
    val rows = remember(output.events, openGate) { outputRows(output.events, openGate).asReversed() }
    val list = rememberLazyListState()
    val scope = rememberCoroutineScope()
    var following by rememberSaveable { mutableStateOf(true) }
    val atStart by remember { derivedStateOf { list.firstVisibleItemIndex == 0 && list.firstVisibleItemScrollOffset < 48 } }
    val nearEnd by remember {
        derivedStateOf {
            val layout = list.layoutInfo
            layout.totalItemsCount > 0 && (layout.visibleItemsInfo.lastOrNull()?.index ?: 0) >= layout.totalItemsCount - 4
        }
    }

    LaunchedEffect(list) {
        snapshotFlow { list.isScrollInProgress to atStart }.filter { (scrolling, _) -> scrolling }.collect { (_, bottom) -> following = bottom }
    }
    LaunchedEffect(output.events, openGate?.openedAt) {
        if (following && !list.isScrollInProgress) list.scrollToItem(0)
    }
    LaunchedEffect(nearEnd, output.hasOlder, output.loading, output.error) {
        if (nearEnd && output.hasOlder && output.loading == null && output.error == null) onLoad(HistoryDirection.Older)
    }
    LaunchedEffect(atStart, output.hasNewer, output.loading, output.error) {
        if (atStart && output.hasNewer && output.loading == null && output.error == null) onLoad(HistoryDirection.Newer)
    }

    Box(Modifier.fillMaxSize()) {
        LazyColumn(state = list, reverseLayout = true, modifier = Modifier.fillMaxSize()) {
            if (gate != null && openGate != null) item(key = "gate-${openGate.openedAt}") { gate() }
            if (task.status == "running" && output.loaded && !output.hasNewer) item(key = "working") {
                Text("Working…", style = MaterialTheme.typography.bodySmall, color = Anvil.colors.run, modifier = Modifier.padding(horizontal = 16.dp, vertical = 8.dp))
            }
            items(rows, key = OutputRow::key, contentType = { it::class }) { OutputRowView(it) }
            if (output.loaded && !output.hasOlder && task.prompt.isNotBlank()) item(key = "prompt") { YourMessage("You", task.prompt) }
            if (output.loading == HistoryDirection.Older || (output.loading != null && rows.isEmpty())) item(key = "loading") {
                Box(Modifier.fillMaxWidth().padding(16.dp), contentAlignment = Alignment.Center) { CircularProgressIndicator() }
            }
        }
        output.error?.let { message ->
            ErrorNotice(message, Modifier.align(Alignment.TopCenter), action = "Retry" to { onLoad(if (output.loaded) HistoryDirection.Newer else HistoryDirection.Latest) })
        }
        if (!following) FilledTonalButton(
            onClick = {
                following = true
                if (output.hasNewer) onLoad(HistoryDirection.Latest)
                scope.launch { list.scrollToItem(0) }
            },
            modifier = Modifier.align(Alignment.BottomCenter).padding(bottom = 10.dp),
        ) { Text("Jump to latest") }
    }
}

@Composable
private fun Composer(task: Task, busy: Boolean, enabled: Boolean, onSend: (String, Boolean, () -> Unit) -> Unit) {
    var text by rememberSaveable(task.id) { mutableStateOf("") }
    var queue by rememberSaveable(task.id) { mutableStateOf(false) }
    val running = task.status == "running"
    val steerable = running && !task.isSession
    Column(
        Modifier.background(MaterialTheme.colorScheme.surfaceContainerLow).padding(horizontal = 12.dp, vertical = 8.dp),
        verticalArrangement = Arrangement.spacedBy(4.dp),
    ) {
        if (task.promptQueue.isNotEmpty()) Text(
            "Queued: ${task.promptQueue.joinToString(" · ") { it.message.lineSequence().first() }}",
            style = MaterialTheme.typography.bodySmall,
            color = Anvil.colors.dim,
            maxLines = 2,
            overflow = TextOverflow.Ellipsis,
        )
        if (steerable) Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            FilterChip(selected = !queue, onClick = { queue = false }, label = { Text("Steer now") })
            FilterChip(selected = queue, onClick = { queue = true }, label = { Text("After this turn") })
        }
        Row(verticalAlignment = Alignment.Bottom, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            OutlinedTextField(
                value = text,
                onValueChange = { text = it },
                placeholder = { Text(if (running) "Send a message to the agent" else "Ask for changes or a follow-up") },
                enabled = !busy,
                maxLines = 5,
                modifier = Modifier.weight(1f),
            )
            Button(
                onClick = { onSend(text.trim(), running && (queue || task.isSession)) { text = "" } },
                enabled = enabled && !busy && text.isNotBlank(),
                modifier = Modifier.padding(bottom = 4.dp),
            ) { Text(if (busy) "Sending…" else "Send") }
        }
    }
}
