package dev.anvil.android.ui

import android.widget.Toast
import androidx.activity.compose.BackHandler
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.saveable.rememberSaveableStateHolder
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import dev.anvil.android.state.AppViewModel
import dev.anvil.android.state.Session

private const val TASK = "task:"
private const val REVIEW = "review:"
private const val NEW_TASK = "new"

@Composable
fun AnvilApp(model: AppViewModel) {
    val session by model.session.collectAsStateWithLifecycle()
    Surface(color = MaterialTheme.colorScheme.background, modifier = Modifier.fillMaxSize()) {
        when (val current = session) {
            null -> ConnectScreen(model.savedAddress, model::connect)
            else -> Workspace(current, onChangeServer = model::disconnect)
        }
    }
}

@Composable
private fun Workspace(session: Session, onChangeServer: () -> Unit) {
    val state by session.store.state.collectAsStateWithLifecycle()
    var route by rememberSaveable(session.address) { mutableStateOf(ArrayList<String>()) }
    val screens = rememberSaveableStateHolder()
    val context = LocalContext.current
    val screen = route.lastOrNull()
    val taskId = screen?.substringAfter(':', "")?.ifEmpty { null }
    val task = taskId?.let { state.tasks[it] }
    val missing = taskId != null && task == null && state.loaded

    fun open(next: String) {
        route = ArrayList(route + next)
    }

    fun back() {
        route = ArrayList(route.dropLast(1))
    }

    LaunchedEffect(taskId, state.loaded) {
        if (taskId == null) session.store.output.close() else if (state.loaded) session.store.openTask(taskId)
    }
    LaunchedEffect(missing) {
        if (missing) {
            route = ArrayList()
            Toast.makeText(context, "That task is no longer in this workspace.", Toast.LENGTH_LONG).show()
        }
    }
    BackHandler(enabled = route.isNotEmpty(), onBack = ::back)

    screens.SaveableStateProvider(screen ?: "tasks") {
        when {
            screen == null -> TaskListScreen(session, onChangeServer, onOpenTask = { open(TASK + it) }, onNewTask = { open(NEW_TASK) })
            screen == NEW_TASK -> NewTaskScreen(session, onBack = ::back, onStarted = {
                screens.removeState(NEW_TASK)
                route = arrayListOf(TASK + it)
            })
            task == null -> Box(Modifier.fillMaxSize(), contentAlignment = Alignment.Center) { CircularProgressIndicator() }
            screen.startsWith(REVIEW) -> ReviewScreen(session, task, onBack = ::back)
            else -> TaskScreen(session, task, onBack = ::back, onOpenTask = { open(TASK + it) }, onReview = { open(REVIEW + task.id) })
        }
    }
}
