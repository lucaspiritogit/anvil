package dev.anvil.android.ui

import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.text.selection.SelectionContainer
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.stateDescription
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.LinkAnnotation
import androidx.compose.ui.text.SpanStyle
import androidx.compose.ui.text.TextLinkStyles
import androidx.compose.ui.text.buildAnnotatedString
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextDecoration
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.text.withLink
import androidx.compose.ui.text.withStyle
import androidx.compose.ui.unit.dp
import dev.anvil.android.protocol.DetailKind
import dev.anvil.android.protocol.InlineStyle
import dev.anvil.android.protocol.MarkdownBlock
import dev.anvil.android.protocol.OutputRow
import dev.anvil.android.protocol.parseInline
import dev.anvil.android.protocol.parseMarkdown

@Composable
fun OutputRowView(row: OutputRow) {
    when (row) {
        is OutputRow.Message -> SelectionContainer { Markdown(row.text, Modifier.padding(horizontal = 16.dp, vertical = 8.dp)) }
        is OutputRow.You -> YourMessage(row.label, row.text)
        is OutputRow.Note -> SelectionContainer {
            Text(
                row.text,
                style = MaterialTheme.typography.bodySmall,
                color = if (row.error) Anvil.colors.danger else Anvil.colors.dim,
                modifier = Modifier.padding(horizontal = 16.dp, vertical = 4.dp),
            )
        }
        is OutputRow.Detail -> Detail(row)
    }
}

@Composable
fun YourMessage(label: String, text: String) {
    Column(
        modifier = Modifier
            .padding(horizontal = 16.dp, vertical = 8.dp)
            .fillMaxWidth()
            .background(MaterialTheme.colorScheme.surfaceContainerHigh, MaterialTheme.shapes.medium)
            .padding(12.dp),
        verticalArrangement = Arrangement.spacedBy(4.dp),
    ) {
        Text(label, style = MaterialTheme.typography.bodySmall, color = Anvil.colors.dim)
        SelectionContainer { Text(text, style = MaterialTheme.typography.bodyLarge) }
    }
}

@Composable
private fun Detail(row: OutputRow.Detail) {
    var expanded by rememberSaveable(row.key) { mutableStateOf(false) }
    val expandable = row.body.isNotEmpty() && row.body != row.summary
    val label = when (row.kind) {
        DetailKind.Thinking -> "Thinking"
        DetailKind.Tool -> "Tool"
        DetailKind.Result -> "Result"
    }
    Column(
        modifier = Modifier
            .fillMaxWidth()
            .clickable(enabled = expandable, onClickLabel = if (expanded) "Hide details" else "Show details") { expanded = !expanded }
            .semantics { if (expandable) stateDescription = if (expanded) "Expanded" else "Collapsed" }
            .padding(horizontal = 16.dp, vertical = 5.dp),
    ) {
        Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            Text(label, style = MaterialTheme.typography.bodySmall, color = if (row.kind == DetailKind.Tool) Anvil.colors.run else Anvil.colors.dim)
            Text(
                row.summary,
                style = MaterialTheme.typography.bodySmall,
                fontFamily = if (row.kind == DetailKind.Thinking) null else Anvil.mono,
                color = Anvil.colors.dim,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
            )
        }
        if (expanded) SelectionContainer {
            if (row.kind == DetailKind.Thinking) Markdown(row.body, Modifier.padding(top = 6.dp)) else CodeBlock(row.body, Modifier.padding(top = 6.dp))
        }
    }
}

@Composable
fun CodeBlock(text: String, modifier: Modifier = Modifier) {
    Text(
        text,
        style = MaterialTheme.typography.bodySmall,
        fontFamily = Anvil.mono,
        softWrap = false,
        modifier = modifier
            .fillMaxWidth()
            .background(MaterialTheme.colorScheme.surfaceContainerLow, MaterialTheme.shapes.small)
            .horizontalScroll(rememberScrollState())
            .padding(10.dp),
    )
}

@Composable
fun Markdown(text: String, modifier: Modifier = Modifier) {
    val blocks = remember(text) { parseMarkdown(text) }
    Column(modifier, verticalArrangement = Arrangement.spacedBy(8.dp)) {
        blocks.forEach { block ->
            when (block) {
                is MarkdownBlock.Paragraph -> Text(inlineText(block.text), style = MaterialTheme.typography.bodyLarge)
                is MarkdownBlock.Heading -> Text(inlineText(block.text), style = MaterialTheme.typography.titleMedium, fontWeight = FontWeight.SemiBold)
                is MarkdownBlock.Item -> Row(
                    Modifier.padding(start = (block.depth * 14).dp),
                    horizontalArrangement = Arrangement.spacedBy(8.dp),
                ) {
                    Text(block.marker, style = MaterialTheme.typography.bodyLarge, color = Anvil.colors.dim)
                    Text(inlineText(block.text), style = MaterialTheme.typography.bodyLarge)
                }
                is MarkdownBlock.Code -> CodeBlock(block.text)
            }
        }
    }
}

@Composable
private fun inlineText(text: String): AnnotatedString {
    val codeBackground = MaterialTheme.colorScheme.surfaceContainerHighest
    val linkColor = MaterialTheme.colorScheme.primary
    return remember(text, codeBackground, linkColor) {
        buildAnnotatedString {
            parseInline(text).forEach { span ->
                when (span.style) {
                    InlineStyle.Plain -> append(span.text)
                    InlineStyle.Bold -> withStyle(SpanStyle(fontWeight = FontWeight.SemiBold)) { append(span.text) }
                    InlineStyle.Code -> withStyle(SpanStyle(fontFamily = Anvil.mono, background = codeBackground)) { append(span.text) }
                    InlineStyle.Link -> withLink(
                        LinkAnnotation.Url(
                            span.url!!,
                            TextLinkStyles(SpanStyle(color = linkColor, textDecoration = TextDecoration.Underline)),
                        ),
                    ) { append(span.text) }
                }
            }
        }
    }
}
