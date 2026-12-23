package dev.anvil.android.protocol

import kotlinx.serialization.Serializable

const val TASK_EVENT_PAGE_SIZE = 500
const val MAX_EVENTS_IN_MEMORY = 4_000

@Serializable
data class TaskEventMedia(val id: String)

@Serializable
data class TaskEventEdit(val path: String, val additions: Int, val deletions: Int, val hunks: String)

@Serializable
data class TaskEvent(
    val id: String,
    val taskId: String,
    val sequence: Long? = null,
    val ts: Long,
    val stream: String,
    val kind: String,
    val category: String,
    val text: String,
    val title: String? = null,
    val edits: List<TaskEventEdit> = emptyList(),
    val media: List<TaskEventMedia> = emptyList(),
) {
    val order: Long get() = sequence ?: 0
}

@Serializable
data class TaskEventCursor(val taskId: String, val sequence: Long)

@Serializable
data class TaskEventsPage(
    val events: List<TaskEvent>,
    val oldestCursor: TaskEventCursor? = null,
    val newestCursor: TaskEventCursor? = null,
    val hasOlder: Boolean,
    val hasNewer: Boolean,
)

@Serializable
data class TaskRewound(val taskId: String)

enum class HistoryDirection { Older, Newer, Latest }

data class TaskOutput(
    val taskId: String,
    val events: List<TaskEvent> = emptyList(),
    val hasOlder: Boolean = false,
    val hasNewer: Boolean = false,
    val followingLatest: Boolean = true,
    val loaded: Boolean = false,
    val loading: HistoryDirection? = null,
    val error: String? = null,
) {
    val oldest: Long? get() = events.firstOrNull()?.sequence
    val newest: Long? get() = events.lastOrNull()?.sequence
}

class HistoryRequest(
    val direction: HistoryDirection,
    val before: Long? = null,
    val after: Long? = null,
) {
    val live = LinkedHashMap<String, TaskEvent>()
    var newestLiveSequence = 0L
}

private fun mergeEvents(vararg groups: List<TaskEvent>): List<TaskEvent> {
    val events = LinkedHashMap<String, TaskEvent>()
    for (group in groups) for (event in group) events[event.id] = event
    return events.values.sortedBy { it.order }
}

fun applyEvent(output: TaskOutput, event: TaskEvent, request: HistoryRequest?, limit: Int = MAX_EVENTS_IN_MEMORY): TaskOutput {
    if (output.taskId != event.taskId) return output
    val index = output.events.indexOfLast { it.id == event.id }
    val previous = output.events.getOrNull(index)
    val sequence = event.sequence ?: previous?.sequence ?: return output
    val ordered = event.copy(sequence = sequence)
    if (request != null) {
        request.newestLiveSequence = maxOf(request.newestLiveSequence, sequence)
        if ((request.before == null || sequence < request.before) && (request.after == null || sequence > request.after)) {
            request.live[event.id] = ordered
            if (request.live.size > limit) {
                val discard = if (request.direction == HistoryDirection.Newer) request.live.values.maxBy { it.order }
                else request.live.values.minBy { it.order }
                request.live.remove(discard.id)
            }
        }
    }
    val beyondTail = sequence > (output.newest ?: 0)
    if (previous == null && !(output.followingLatest && beyondTail)) {
        return if (beyondTail) output.copy(hasNewer = true) else output
    }
    val merged = if (previous != null) output.events.toMutableList().also { it[index] = ordered } else output.events + ordered
    val events = merged.takeLast(limit)
    return output.copy(events = events, hasOlder = output.hasOlder || merged.size > events.size)
}

fun applyPage(output: TaskOutput, page: TaskEventsPage, request: HistoryRequest, limit: Int = MAX_EVENTS_IN_MEMORY): TaskOutput {
    val direction = request.direction
    val replacing = direction == HistoryDirection.Latest
    val ids = page.events.mapTo(HashSet()) { it.id }
    val tail = page.newestCursor?.sequence ?: request.after ?: 0
    val live = request.live.values.filter {
        it.id in ids || ((replacing || (direction == HistoryDirection.Newer && !page.hasNewer)) && it.order > tail)
    }
    val fetched = mergeEvents(page.events, live)
    val merged = if (replacing) fetched else mergeEvents(fetched, output.events)
    val events = if (direction == HistoryDirection.Older) merged.take(limit) else merged.takeLast(limit)
    val trimmed = merged.size > events.size
    val hasOlder = when (direction) {
        HistoryDirection.Older -> page.hasOlder
        HistoryDirection.Latest -> page.hasOlder || trimmed
        HistoryDirection.Newer -> output.hasOlder || trimmed
    }
    val hasNewer = if (direction == HistoryDirection.Older) output.hasNewer || trimmed
    else page.hasNewer || request.newestLiveSequence > (events.lastOrNull()?.order ?: 0)
    return TaskOutput(
        taskId = output.taskId,
        events = events,
        hasOlder = hasOlder,
        hasNewer = hasNewer,
        followingLatest = direction != HistoryDirection.Older && !hasNewer,
        loaded = true,
    )
}
