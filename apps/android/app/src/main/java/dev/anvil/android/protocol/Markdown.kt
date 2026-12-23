package dev.anvil.android.protocol

sealed interface MarkdownBlock {
    data class Paragraph(val text: String) : MarkdownBlock
    data class Heading(val text: String) : MarkdownBlock
    data class Item(val marker: String, val text: String, val depth: Int) : MarkdownBlock
    data class Code(val text: String) : MarkdownBlock
}

private val heading = Regex("^#{1,6}\\s+(.*)$")
private val listItem = Regex("^(\\s*)([-*+]|\\d+[.)])\\s+(.*)$")

fun parseMarkdown(text: String): List<MarkdownBlock> {
    val blocks = mutableListOf<MarkdownBlock>()
    val paragraph = mutableListOf<String>()
    var code: MutableList<String>? = null
    fun flush() {
        if (paragraph.isNotEmpty()) blocks += MarkdownBlock.Paragraph(paragraph.joinToString("\n"))
        paragraph.clear()
    }
    for (line in text.lines()) {
        val open = code
        if (line.trimStart().startsWith("```")) {
            if (open == null) {
                flush()
                code = mutableListOf()
            } else {
                blocks += MarkdownBlock.Code(open.joinToString("\n"))
                code = null
            }
            continue
        }
        if (open != null) {
            open += line
            continue
        }
        val title = heading.find(line)
        val item = listItem.find(line)
        when {
            line.isBlank() -> flush()
            title != null -> {
                flush()
                blocks += MarkdownBlock.Heading(title.groupValues[1])
            }
            item != null -> {
                flush()
                val (indent, marker, content) = item.destructured
                blocks += MarkdownBlock.Item(if (marker.first().isDigit()) marker else "•", content, (indent.length / 2).coerceAtMost(4))
            }
            else -> paragraph += line
        }
    }
    flush()
    code?.let { blocks += MarkdownBlock.Code(it.joinToString("\n")) }
    return blocks
}

enum class InlineStyle { Plain, Bold, Code, Link }

data class InlineSpan(val text: String, val style: InlineStyle, val url: String? = null)

private val inline = Regex("`([^`]+)`|\\*\\*([^*]+)\\*\\*|\\[([^\\]]+)]\\((https?://[^)\\s]+)\\)")

fun parseInline(text: String): List<InlineSpan> {
    val spans = mutableListOf<InlineSpan>()
    var position = 0
    for (match in inline.findAll(text)) {
        if (match.range.first > position) spans += InlineSpan(text.substring(position, match.range.first), InlineStyle.Plain)
        val (code, bold, label, url) = match.destructured
        spans += when {
            code.isNotEmpty() -> InlineSpan(code, InlineStyle.Code)
            bold.isNotEmpty() -> InlineSpan(bold, InlineStyle.Bold)
            else -> InlineSpan(label, InlineStyle.Link, url)
        }
        position = match.range.last + 1
    }
    if (position < text.length) spans += InlineSpan(text.substring(position), InlineStyle.Plain)
    return spans
}
