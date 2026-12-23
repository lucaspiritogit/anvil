package dev.anvil.android.state

import dev.anvil.android.net.AnvilApi
import dev.anvil.android.net.Rpc
import dev.anvil.android.protocol.AnvilJson
import dev.anvil.android.protocol.HistoryDirection
import dev.anvil.android.protocol.HistoryRequest
import dev.anvil.android.protocol.TaskEvent
import dev.anvil.android.protocol.TaskEventsPage
import dev.anvil.android.protocol.TaskOutput
import dev.anvil.android.protocol.applyEvent
import dev.anvil.android.protocol.applyPage
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.launch
import kotlinx.serialization.SerializationException
import kotlinx.serialization.json.decodeFromJsonElement

class OutputController(private val api: AnvilApi, private val scope: CoroutineScope) {
    private val mutableOutput = MutableStateFlow<TaskOutput?>(null)
    val output: StateFlow<TaskOutput?> = mutableOutput.asStateFlow()

    private var request: HistoryRequest? = null

    fun open(taskId: String) {
        if (mutableOutput.value?.taskId == taskId) return
        request = null
        mutableOutput.value = TaskOutput(taskId)
        load(HistoryDirection.Latest)
    }

    fun close() {
        request = null
        mutableOutput.value = null
    }

    fun refetch() {
        if (mutableOutput.value == null) return
        request = null
        load(HistoryDirection.Latest)
    }

    fun rewound(taskId: String) {
        if (mutableOutput.value?.taskId != taskId) return
        request = null
        mutableOutput.value = TaskOutput(taskId)
        load(HistoryDirection.Latest)
    }

    fun receive(event: TaskEvent) {
        val current = mutableOutput.value ?: return
        mutableOutput.value = applyEvent(current, event, request)
    }

    fun load(direction: HistoryDirection) {
        val current = mutableOutput.value ?: return
        if (request != null) return
        if (direction == HistoryDirection.Older && (!current.hasOlder || current.oldest == null)) return
        if (direction == HistoryDirection.Newer && (!current.hasNewer || current.newest == null)) return
        val started = HistoryRequest(
            direction = direction,
            before = current.oldest.takeIf { direction == HistoryDirection.Older },
            after = current.newest.takeIf { direction == HistoryDirection.Newer },
        )
        request = started
        mutableOutput.value = current.copy(
            loading = direction,
            error = null,
            followingLatest = direction != HistoryDirection.Older && current.followingLatest,
        )
        scope.launch {
            try {
                val page = AnvilJson.decodeFromJsonElement<TaskEventsPage>(
                    api.invoke(Rpc.eventsPage(current.taskId, before = started.before, after = started.after)),
                )
                if (request === started) finish { applyPage(it, page, started) }
            } catch (error: CancellationException) {
                throw error
            } catch (error: Exception) {
                val message = if (error is SerializationException) UNREADABLE_REPLY else error.message ?: "Could not load the output."
                if (request === started) finish { it.copy(loading = null, error = message) }
            }
        }
    }

    private fun finish(change: (TaskOutput) -> TaskOutput) {
        request = null
        mutableOutput.value = mutableOutput.value?.let(change)
    }
}
