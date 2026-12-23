package dev.anvil.android.ui

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.dp
import dev.anvil.android.R
import dev.anvil.android.protocol.TaskStatusKind
import dev.anvil.android.state.Connection

@Composable
fun statusColor(kind: TaskStatusKind): Color = when (kind) {
    TaskStatusKind.Running -> Anvil.colors.run
    TaskStatusKind.NeedsInput -> Anvil.colors.warn
    TaskStatusKind.Review -> Anvil.colors.review
    TaskStatusKind.Done -> Anvil.colors.ok
    TaskStatusKind.Failed -> Anvil.colors.danger
    TaskStatusKind.Idle -> Anvil.colors.dim
}

@Composable
fun BackButton(onClick: () -> Unit) {
    IconButton(onClick = onClick) {
        Icon(painterResource(R.drawable.ic_back), contentDescription = "Back")
    }
}

@Composable
fun Notice(text: String, color: Color, background: Color, modifier: Modifier = Modifier, action: Pair<String, () -> Unit>? = null) {
    Row(
        modifier = modifier
            .fillMaxWidth()
            .background(background)
            .padding(start = 16.dp, end = 8.dp)
            .semantics { liveRegion = LiveRegionMode.Polite },
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Text(text, color = color, style = MaterialTheme.typography.bodySmall, modifier = Modifier.weight(1f).padding(vertical = 10.dp))
        action?.let { (label, onClick) -> TextButton(onClick = onClick) { Text(label) } }
    }
}

@Composable
fun ErrorNotice(text: String, modifier: Modifier = Modifier, action: Pair<String, () -> Unit>? = null) =
    Notice(text, Anvil.colors.danger, Anvil.colors.dangerTint, modifier, action)

@Composable
fun ConnectionNotice(connection: Connection, onRetry: () -> Unit) {
    if (connection is Connection.Offline) {
        Notice("${connection.message} Reconnecting…", Anvil.colors.warn, Anvil.colors.warnTint, action = "Retry" to onRetry)
    }
}
