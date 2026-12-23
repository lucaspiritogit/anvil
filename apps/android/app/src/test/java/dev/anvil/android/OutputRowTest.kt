package dev.anvil.android

import dev.anvil.android.protocol.DetailKind
import dev.anvil.android.protocol.InlineSpan
import dev.anvil.android.protocol.InlineStyle
import dev.anvil.android.protocol.MarkdownBlock
import dev.anvil.android.protocol.OpenGate
import dev.anvil.android.protocol.OutputRow
import dev.anvil.android.protocol.TaskEvent
import dev.anvil.android.protocol.TaskEventEdit
import dev.anvil.android.protocol.TaskEventMedia
import dev.anvil.android.protocol.outputRow
import dev.anvil.android.protocol.outputRows
import dev.anvil.android.protocol.parseInline
import dev.anvil.android.protocol.parseMarkdown
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class OutputRowTest {
    private fun event(category: String, text: String) =
        TaskEvent(id = "e", taskId = "task", sequence = 1, ts = 1, stream = "stdout", kind = "output", category = category, text = text)

    @Test
    fun `turns events into readable rows`() {
        assertEquals(OutputRow.Message("e", "Ready."), outputRow(event("message", "Ready.\nANVIL_GATE 1")))
        assertEquals(OutputRow.You("e", "You (steered)", "Use HTTPS"), outputRow(event("system", "You (steered):\nUse HTTPS")))
        assertEquals(OutputRow.Message("e", "You:\nquoted"), outputRow(event("message", "You:\nquoted")))
        assertEquals(OutputRow.Note("e", "exit 1", error = true), outputRow(event("error", "exit 1\n")))
        assertEquals(OutputRow.Detail("e", DetailKind.Tool, "Bash  npm test", "npm test"), outputRow(event("tool_use", "Bash\nnpm test")))
        assertNull(outputRow(event("thinking", "  ")))
        assertNull(outputRow(event("message", "ANVIL_ROUTE 2")))
    }

    @Test
    fun `shows an open question once`() {
        val gate = OpenGate("task", 1, approval = true, text = "## Plan", factory = "Factory", stage = "plan")
        val note = event("system", "Waiting for your reply: ## Plan")
        assertEquals(emptyList<OutputRow>(), outputRows(listOf(note), gate))
        assertEquals(1, outputRows(listOf(note), gate.copy(text = "## Newer plan")).size)
        assertEquals(1, outputRows(listOf(note), null).size)
    }

    @Test
    fun `shows edits and mentions images`() {
        val edit = event("tool_use", "Edit").copy(title = "Edit", edits = listOf(TaskEventEdit("a.kt", 1, 0, "@@ -1 +1 @@\n+x")))
        assertEquals(OutputRow.Detail("e", DetailKind.Tool, "Edit  a.kt", "a.kt  +1 −0\n@@ -1 +1 @@\n+x"), outputRow(edit))
        val image = event("tool_result", "").copy(media = listOf(TaskEventMedia("m")))
        assertEquals("1 image, open Anvil on your computer to view", (outputRow(image) as OutputRow.Detail).summary)
    }

    @Test
    fun `parses the Markdown agents write`() {
        assertEquals(
            listOf(
                MarkdownBlock.Heading("Plan"),
                MarkdownBlock.Paragraph("First\nsecond"),
                MarkdownBlock.Item("•", "one", 0),
                MarkdownBlock.Item("2.", "two", 1),
                MarkdownBlock.Code("# not a heading\n"),
                MarkdownBlock.Code("unclosed"),
            ),
            parseMarkdown("## Plan\nFirst\nsecond\n\n- one\n  2. two\n```sh\n# not a heading\n\n```\n```\nunclosed"),
        )
        assertEquals(
            listOf(
                InlineSpan("Run ", InlineStyle.Plain),
                InlineSpan("a ** b", InlineStyle.Code),
                InlineSpan(" ", InlineStyle.Plain),
                InlineSpan("now", InlineStyle.Bold),
                InlineSpan(" ", InlineStyle.Plain),
                InlineSpan("docs", InlineStyle.Link, "https://example.com/a"),
                InlineSpan(" [x](javascript:alert)", InlineStyle.Plain),
            ),
            parseInline("Run `a ** b` **now** [docs](https://example.com/a) [x](javascript:alert)"),
        )
    }
}
