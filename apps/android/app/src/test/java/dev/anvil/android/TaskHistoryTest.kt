package dev.anvil.android

import dev.anvil.android.protocol.HistoryDirection
import dev.anvil.android.protocol.HistoryRequest
import dev.anvil.android.protocol.TaskEvent
import dev.anvil.android.protocol.TaskEventCursor
import dev.anvil.android.protocol.TaskEventsPage
import dev.anvil.android.protocol.TaskOutput
import dev.anvil.android.protocol.applyEvent
import dev.anvil.android.protocol.applyPage
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertSame
import org.junit.Assert.assertTrue
import org.junit.Test

class TaskHistoryTest {
    private fun event(sequence: Long?, text: String = "event $sequence", id: String = "e$sequence", taskId: String = "task") =
        TaskEvent(id = id, taskId = taskId, sequence = sequence, ts = 1, stream = "stdout", kind = "output", category = "message", text = text)

    private fun page(range: LongRange, hasOlder: Boolean = false, hasNewer: Boolean = false) = TaskEventsPage(
        events = range.map { event(it) },
        oldestCursor = TaskEventCursor("task", range.first),
        newestCursor = TaskEventCursor("task", range.last),
        hasOlder = hasOlder,
        hasNewer = hasNewer,
    )

    private fun loaded(range: LongRange, hasOlder: Boolean = false, hasNewer: Boolean = false, following: Boolean = true) =
        TaskOutput("task", range.map { event(it) }, hasOlder, hasNewer, following, loaded = true)

    private fun TaskOutput.sequences() = events.map { it.sequence }

    @Test
    fun `appends live events and replaces repeated ones in place`() {
        val appended = applyEvent(loaded(1L..2L), event(3), null)
        assertEquals(listOf(1L, 2L, 3L), appended.sequences())
        val replaced = applyEvent(appended, event(null, "grown", id = "e2"), null)
        assertEquals(listOf(1L, 2L, 3L), replaced.sequences())
        assertEquals("grown", replaced.events[1].text)
    }

    @Test
    fun `ignores other tasks, unknown updates and older events`() {
        val output = loaded(5L..6L)
        assertSame(output, applyEvent(output, event(7, taskId = "other"), null))
        assertSame(output, applyEvent(output, event(null, id = "unknown"), null))
        assertSame(output, applyEvent(output, event(4), null))
    }

    @Test
    fun `does not append while reading older output`() {
        val output = applyEvent(loaded(1L..2L, following = false), event(3), null)
        assertEquals(listOf(1L, 2L), output.sequences())
        assertTrue(output.hasNewer)
    }

    @Test
    fun `keeps the newest events when the limit is reached`() {
        val output = applyEvent(loaded(1L..3L), event(4), null, limit = 3)
        assertEquals(listOf(2L, 3L, 4L), output.sequences())
        assertTrue(output.hasOlder)
    }

    @Test
    fun `keeps live events that arrive while the latest page loads`() {
        val request = HistoryRequest(HistoryDirection.Latest)
        var output = TaskOutput("task")
        output = applyEvent(output, event(2, "newer text"), request)
        output = applyEvent(output, event(4), request)
        val merged = applyPage(output, page(1L..3L, hasOlder = true), request)
        assertEquals(listOf(1L, 2L, 3L, 4L), merged.sequences())
        assertEquals("newer text", merged.events[1].text)
        assertTrue(merged.hasOlder)
        assertFalse(merged.hasNewer)
        assertTrue(merged.followingLatest)
    }

    @Test
    fun `a refetched latest page drops events the server no longer has`() {
        val merged = applyPage(loaded(1L..9L), page(1L..3L), HistoryRequest(HistoryDirection.Latest))
        assertEquals(listOf(1L, 2L, 3L), merged.sequences())
    }

    @Test
    fun `an older page extends the start and trims the end`() {
        val request = HistoryRequest(HistoryDirection.Older, before = 4)
        val merged = applyPage(loaded(4L..6L, hasOlder = true), page(1L..3L), request, limit = 5)
        assertEquals(listOf(1L, 2L, 3L, 4L, 5L), merged.sequences())
        assertFalse(merged.hasOlder)
        assertTrue(merged.hasNewer)
        assertFalse(merged.followingLatest)
    }

    @Test
    fun `a newer page catches up and follows again`() {
        val request = HistoryRequest(HistoryDirection.Newer, after = 3)
        val waiting = applyEvent(loaded(1L..3L, hasNewer = true, following = false), event(6), request)
        val merged = applyPage(waiting, page(4L..5L), request)
        assertEquals(listOf(1L, 2L, 3L, 4L, 5L, 6L), merged.sequences())
        assertTrue(merged.followingLatest)

        val partial = applyPage(loaded(1L..3L, hasNewer = true, following = false), page(4L..5L, hasNewer = true), HistoryRequest(HistoryDirection.Newer, after = 3))
        assertTrue(partial.hasNewer)
        assertFalse(partial.followingLatest)
    }
}
