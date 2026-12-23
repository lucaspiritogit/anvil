package dev.anvil.android.ui

import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.itemsIndexed
import androidx.compose.foundation.selection.toggleable
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Button
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Scaffold
import androidx.compose.material3.Switch
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.TopAppBar
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateMapOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.stateDescription
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import dev.anvil.android.protocol.DiffFile
import dev.anvil.android.protocol.DiffLine
import dev.anvil.android.protocol.DiffLineKind
import dev.anvil.android.protocol.Task
import dev.anvil.android.protocol.TaskCommit
import dev.anvil.android.protocol.canShip
import dev.anvil.android.protocol.diffRevision
import dev.anvil.android.protocol.parsePatch
import dev.anvil.android.state.Connection
import dev.anvil.android.state.Session
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext

private const val COLLAPSED_ABOVE = 400

private data class LoadedDiff(val revision: String, val files: List<DiffFile>, val commits: List<TaskCommit>)

@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun ReviewScreen(session: Session, task: Task, onBack: () -> Unit) {
    val store = session.store
    val state by store.state.collectAsStateWithLifecycle()
    val revision = diffRevision(task)
    var diff by remember { mutableStateOf<LoadedDiff?>(null) }
    var target by remember { mutableStateOf<String?>(null) }
    var error by remember { mutableStateOf<String?>(null) }
    var attempt by remember { mutableIntStateOf(0) }
    var confirming by remember(revision) { mutableStateOf(false) }
    val expanded = remember(revision) { mutableStateMapOf<String, Boolean>() }
    val project = state.projects.find { it.id == task.projectId }
    val online = state.connection == Connection.Online
    val shipping = task.id in state.shipping

    LaunchedEffect(revision, attempt, online) {
        if (!online || diff?.revision == revision) return@LaunchedEffect
        try {
            error = null
            val loaded = store.diff(task.id)
            diff = LoadedDiff(revision, withContext(Dispatchers.Default) { parsePatch(loaded.patch) }, loaded.commits)
        } catch (cause: CancellationException) {
            throw cause
        } catch (cause: Exception) {
            error = cause.message ?: "Could not load the changes."
        }
    }
    LaunchedEffect(project?.id, project?.shipBranch, online) {
        if (online && project != null) target = store.shipTarget(task, project)
    }

    if (confirming && project != null) ShipDialog(
        target = target,
        pushByDefault = project.shipPushes,
        onDismiss = { confirming = false },
        onShip = { push ->
            confirming = false
            store.ship(task.id, push)
        },
    )

    val current = diff
    Scaffold(
        topBar = {
            TopAppBar(
                navigationIcon = { BackButton(onBack) },
                title = {
                    Column {
                        Text("Changes", style = MaterialTheme.typography.titleLarge)
                        Text(task.title, style = MaterialTheme.typography.bodySmall, color = Anvil.colors.dim, maxLines = 1, overflow = TextOverflow.Ellipsis)
                    }
                },
            )
        },
        bottomBar = {
            Column(Modifier.fillMaxWidth().background(MaterialTheme.colorScheme.surfaceContainerLow).navigationBarsPadding()) {
                shippedText(task)?.let { Text(it, color = Anvil.colors.ok, modifier = Modifier.padding(16.dp)) }
                if (canShip(task) || shipping) Button(
                    onClick = { confirming = true },
                    enabled = online && !shipping && current?.revision == revision && project != null,
                    modifier = Modifier.fillMaxWidth().padding(16.dp),
                ) { Text(if (shipping) "Shipping…" else target?.let { "Ship to $it" } ?: "Ship") }
            }
        },
    ) { padding ->
        Column(Modifier.padding(padding).fillMaxSize()) {
            ConnectionNotice(state.connection, store::retryNow)
            state.shipErrors[task.id]?.let { ErrorNotice(it, action = "Dismiss" to { store.dismissShipError(task.id) }) }
            error?.let { ErrorNotice(it, action = "Retry" to { attempt++ }) }
            when {
                current == null -> if (error == null) Box(Modifier.fillMaxSize(), contentAlignment = Alignment.Center) { CircularProgressIndicator() }
                current.files.isEmpty() -> Text("No changes to show.", color = Anvil.colors.dim, modifier = Modifier.padding(24.dp))
                else -> DiffList(current, expanded)
            }
        }
    }
}

private fun shippedText(task: Task): String? {
    if (task.deliveryStatus != "approved") return null
    val shipped = task.shippedCommit ?: task.headCommit
    return if (shipped != null && shipped == task.pushedCommit) "Shipped and pushed" else "Shipped, not pushed"
}

@Composable
private fun ShipDialog(target: String?, pushByDefault: Boolean, onDismiss: () -> Unit, onShip: (Boolean) -> Unit) {
    var push by remember { mutableStateOf(pushByDefault) }
    val branch = target ?: "the project's ship branch"
    AlertDialog(
        onDismissRequest = onDismiss,
        title = { Text("Ship these changes?") },
        text = {
            Column(verticalArrangement = Arrangement.spacedBy(12.dp)) {
                Text("Anvil commits them to $branch on your computer. The agent writes the commit message.")
                Row(
                    Modifier.fillMaxWidth().toggleable(value = push, role = Role.Switch, onValueChange = { push = it }),
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    Text("Push to origin", Modifier.weight(1f), color = MaterialTheme.colorScheme.onSurface)
                    Switch(checked = push, onCheckedChange = null)
                }
            }
        },
        confirmButton = { TextButton(onClick = { onShip(push) }) { Text(if (push) "Ship and push" else "Ship without pushing") } },
        dismissButton = { TextButton(onClick = onDismiss) { Text("Cancel") } },
    )
}

@Composable
private fun DiffList(diff: LoadedDiff, expanded: MutableMap<String, Boolean>) {
    LazyColumn(Modifier.fillMaxSize()) {
        item(key = "summary") {
            Column(Modifier.padding(16.dp), verticalArrangement = Arrangement.spacedBy(4.dp)) {
                Row(horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                    Text("${diff.files.size} file${if (diff.files.size == 1) "" else "s"}", style = MaterialTheme.typography.titleMedium)
                    Text("+${diff.files.sumOf { it.additions }}", color = Anvil.colors.ok, fontFamily = Anvil.mono)
                    Text("−${diff.files.sumOf { it.deletions }}", color = Anvil.colors.danger, fontFamily = Anvil.mono)
                }
                diff.commits.forEach {
                    Text("${it.sha.take(7)}  ${it.subject}", style = MaterialTheme.typography.bodySmall, color = Anvil.colors.dim, maxLines = 1, overflow = TextOverflow.Ellipsis)
                }
            }
        }
        diff.files.forEachIndexed { position, file ->
            val open = expanded[file.path] ?: (file.lines.size <= COLLAPSED_ABOVE)
            stickyHeader(key = "file:$position") { FileHeader(file, open) { expanded[file.path] = !open } }
            if (open) itemsIndexed(file.lines, key = { index, _ -> "$position:$index" }, contentType = { _, line -> line.kind }) { _, line -> DiffLineView(line) }
        }
    }
}

@Composable
private fun FileHeader(file: DiffFile, open: Boolean, onToggle: () -> Unit) {
    Column(Modifier.background(MaterialTheme.colorScheme.surfaceContainerHigh)) {
        Row(
            Modifier
                .fillMaxWidth()
                .clickable(onClickLabel = if (open) "Collapse file" else "Expand file", onClick = onToggle)
                .semantics { stateDescription = if (open) "Expanded" else "Collapsed" }
                .padding(horizontal = 16.dp, vertical = 10.dp),
            horizontalArrangement = Arrangement.spacedBy(8.dp),
        ) {
            Column(Modifier.weight(1f)) {
                Text(file.path, style = MaterialTheme.typography.bodySmall, fontFamily = Anvil.mono, maxLines = 1, overflow = TextOverflow.StartEllipsis)
                file.note?.let { Text(it, style = MaterialTheme.typography.bodySmall, color = Anvil.colors.dim) }
            }
            Text("+${file.additions}", style = MaterialTheme.typography.bodySmall, fontFamily = Anvil.mono, color = Anvil.colors.ok)
            Text("−${file.deletions}", style = MaterialTheme.typography.bodySmall, fontFamily = Anvil.mono, color = Anvil.colors.danger)
        }
        HorizontalDivider(color = Anvil.colors.line)
    }
}

@Composable
private fun DiffLineView(line: DiffLine) {
    val background = when (line.kind) {
        DiffLineKind.Added -> Anvil.colors.okTint
        DiffLineKind.Removed -> Anvil.colors.dangerTint
        DiffLineKind.Hunk -> MaterialTheme.colorScheme.surfaceContainerLow
        else -> MaterialTheme.colorScheme.background
    }
    val sign = when (line.kind) {
        DiffLineKind.Added -> "+"
        DiffLineKind.Removed -> "−"
        else -> " "
    }
    val quiet = line.kind == DiffLineKind.Hunk || line.kind == DiffLineKind.Meta
    Row(Modifier.fillMaxWidth().background(background).padding(end = 8.dp)) {
        Text(
            (line.newLine ?: line.oldLine)?.toString().orEmpty(),
            fontFamily = Anvil.mono, fontSize = 10.sp, lineHeight = 17.sp, color = Anvil.colors.dim, textAlign = TextAlign.End,
            modifier = Modifier.width(36.dp).padding(end = 6.dp),
        )
        Text(sign, fontFamily = Anvil.mono, fontSize = 11.sp, lineHeight = 17.sp, color = Anvil.colors.dim, modifier = Modifier.width(12.dp))
        Text(line.text.replace("\t", "    "), fontFamily = Anvil.mono, fontSize = 11.sp, lineHeight = 17.sp, color = if (quiet) Anvil.colors.dim else MaterialTheme.colorScheme.onBackground)
    }
}
