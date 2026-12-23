package dev.anvil.android.ui

import androidx.compose.foundation.Image
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.offset
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.safeDrawingPadding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Button
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.unit.dp
import dev.anvil.android.R
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.launch

@Composable
fun ConnectScreen(savedAddress: String, onConnect: suspend (String) -> Unit) {
    var address by rememberSaveable { mutableStateOf(savedAddress) }
    var error by rememberSaveable { mutableStateOf<String?>(null) }
    var busy by remember { mutableStateOf(false) }
    val scope = rememberCoroutineScope()
    val submit = {
        if (!busy) {
            busy = true
            error = null
            scope.launch {
                try {
                    onConnect(address)
                } catch (cause: CancellationException) {
                    throw cause
                } catch (cause: Exception) {
                    error = cause.message ?: "Could not connect to Anvil."
                } finally {
                    busy = false
                }
            }
        }
    }
    Column(
        modifier = Modifier
            .fillMaxSize()
            .safeDrawingPadding()
            .verticalScroll(rememberScrollState())
            .padding(horizontal = 24.dp, vertical = 40.dp),
        verticalArrangement = Arrangement.spacedBy(16.dp),
    ) {
        Image(painterResource(R.drawable.ic_launcher_foreground), contentDescription = null, modifier = Modifier.size(120.dp).offset(x = (-35).dp))
        Text("Connect to Anvil", style = MaterialTheme.typography.headlineMedium)
        Text(
            "Your agents and projects stay on your computer. Turn on Tailscale on this phone, then enter the HTTPS address from Settings > Connections in Anvil.",
            color = Anvil.colors.dim,
        )
        OutlinedTextField(
            value = address,
            onValueChange = { address = it; error = null },
            label = { Text("Server address") },
            placeholder = { Text("https://my-computer.example.ts.net") },
            singleLine = true,
            isError = error != null,
            supportingText = error?.let { { Text(it) } },
            keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Uri, imeAction = ImeAction.Go, autoCorrectEnabled = false),
            keyboardActions = KeyboardActions(onGo = { submit() }),
            modifier = Modifier.fillMaxWidth(),
        )
        Button(onClick = submit, enabled = !busy && address.isNotBlank(), modifier = Modifier.fillMaxWidth()) {
            Text(if (busy) "Connecting…" else "Connect")
        }
        Text(
            "Anvil has no password. Anyone who can reach this address controls your agents, so limit it to devices you trust.",
            style = MaterialTheme.typography.bodySmall,
            color = Anvil.colors.dim,
        )
    }
}
