package dev.anvil.android.protocol

sealed interface OutputRow {
    val key: String

    data class Message(override val key: String, val text: String) : OutputRow
    data class You(override val key: String, val label: String, val text: String) : OutputRow
    data class Detail(override val key: String, val kind: DetailKind, val summary: String, val body: String) : OutputRow
    data class Note(override val key: String, val text: String, val error: Boolean) : OutputRow
}

enum class DetailKind { Thinking, Tool, Result }

private const val MAX_BODY = 20_000
private const val MAX_SUMMARY = 160
private val yourMessage = Regex("^(You(?: \\([^)\\n]*\\))?):\\n")
private val factoryMarker = Regex("(?:^|\\n)ANVIL_(GATE|ROUTE|REASK|ESCALATE|BLOCKED) \\d+\\s*$")

fun outputRows(events: List<TaskEvent>, gate: OpenGate?): List<OutputRow> =
    events.filterNot { gate != null && it.category == "system" && it.text == "Waiting for your reply: ${gate.text}" }.mapNotNull(::outputRow)

fun outputRow(event: TaskEvent): OutputRow? {
    val text = event.text.trimEnd()
    yourMessage.find(text)?.takeIf { event.category == "system" }?.let {
        return OutputRow.You(event.id, it.groupValues[1], text.substring(it.range.last + 1))
    }
    return when (event.category) {
        "message" -> text.replace(factoryMarker, "").trim().ifEmpty { null }?.let { OutputRow.Message(event.id, it) }
        "thinking" -> detail(event, DetailKind.Thinking, text.trim())
        "tool_use" -> tool(event, text)
        "tool_result" -> detail(event, DetailKind.Result, text.trim())
        "error" -> text.trim().ifEmpty { null }?.let { OutputRow.Note(event.id, it.take(MAX_BODY), error = true) }
        else -> text.trim().ifEmpty { null }?.let { OutputRow.Note(event.id, it.take(MAX_BODY), error = false) }
    }
}

private fun summary(text: String): String = text.lineSequence().firstOrNull { it.isNotBlank() }?.trim()?.take(MAX_SUMMARY).orEmpty()

private fun detail(event: TaskEvent, kind: DetailKind, text: String): OutputRow? {
    val images = if (event.media.isEmpty()) "" else "${event.media.size} image${if (event.media.size == 1) "" else "s"}, open Anvil on your computer to view"
    val body = listOf(text, images).filter { it.isNotEmpty() }.joinToString("\n")
    return if (body.isEmpty()) null else OutputRow.Detail(event.id, kind, summary(body), body.take(MAX_BODY))
}

private fun tool(event: TaskEvent, text: String): OutputRow {
    val name = event.title ?: summary(text)
    val rest = text.substringAfter('\n', "").trim()
    val edits = event.edits.joinToString("\n\n") { "${it.path}  +${it.additions} −${it.deletions}\n${it.hunks}" }
    val hint = event.edits.firstOrNull()?.path ?: if (event.title == null) summary(rest) else ""
    return OutputRow.Detail(
        key = event.id,
        kind = DetailKind.Tool,
        summary = listOf(name, hint).filter { it.isNotEmpty() }.joinToString("  ").take(MAX_SUMMARY),
        body = listOf(rest, edits).filter { it.isNotEmpty() }.joinToString("\n\n").take(MAX_BODY),
    )
}
