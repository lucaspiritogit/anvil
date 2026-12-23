package dev.anvil.android.ui

import androidx.compose.foundation.border
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.text.selection.SelectionContainer
import androidx.compose.material3.Button
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.unit.dp
import dev.anvil.android.protocol.GateReply
import dev.anvil.android.protocol.OpenGate

@Composable
fun GateCard(gate: OpenGate, busy: Boolean, onReply: (GateReply) -> Unit) {
    var text by rememberSaveable(gate.taskId, gate.openedAt) { mutableStateOf("") }
    var revising by rememberSaveable(gate.taskId, gate.openedAt) { mutableStateOf(false) }
    Column(
        modifier = Modifier
            .padding(16.dp)
            .fillMaxWidth()
            .border(1.dp, Anvil.colors.warn, MaterialTheme.shapes.medium)
            .padding(14.dp),
        verticalArrangement = Arrangement.spacedBy(12.dp),
    ) {
        Text(
            "${if (gate.approval) "Approval required" else "Question for you"} · ${gate.factory} · ${gate.stage}",
            style = MaterialTheme.typography.bodySmall,
            color = Anvil.colors.warn,
        )
        SelectionContainer { Markdown(gate.text) }
        if (gate.approval && !revising) {
            Button(onClick = { onReply(GateReply.Approve) }, enabled = !busy, modifier = Modifier.fillMaxWidth()) { Text("Approve") }
            Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween) {
                TextButton(onClick = { revising = true }, enabled = !busy) { Text("Request changes") }
                TextButton(onClick = { onReply(GateReply.Stop) }, enabled = !busy) { Text("Stop", color = Anvil.colors.danger) }
            }
        } else {
            OutlinedTextField(
                value = text,
                onValueChange = { text = it },
                enabled = !busy,
                label = { Text(if (revising) "What should change?" else "Your answer") },
                maxLines = 6,
                modifier = Modifier.fillMaxWidth(),
            )
            Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                Button(
                    onClick = { onReply(if (revising) GateReply.Revise(text) else GateReply.Answer(text)) },
                    enabled = !busy && text.isNotBlank(),
                ) { Text(if (revising) "Send feedback" else "Send answer") }
                if (revising) TextButton(onClick = { revising = false }, enabled = !busy) { Text("Back") }
            }
        }
    }
}
