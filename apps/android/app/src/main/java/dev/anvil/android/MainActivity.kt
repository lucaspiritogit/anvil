package dev.anvil.android

import android.os.Bundle
import androidx.activity.ComponentActivity
import androidx.activity.compose.setContent
import androidx.activity.enableEdgeToEdge
import androidx.activity.viewModels
import dev.anvil.android.state.AppViewModel
import dev.anvil.android.ui.AnvilApp
import dev.anvil.android.ui.AnvilTheme

class MainActivity : ComponentActivity() {
    private val model: AppViewModel by viewModels()

    override fun onCreate(savedInstanceState: Bundle?) {
        enableEdgeToEdge()
        super.onCreate(savedInstanceState)
        setContent {
            AnvilTheme {
                AnvilApp(model)
            }
        }
    }

    override fun onStart() {
        super.onStart()
        model.onVisible()
    }

    override fun onStop() {
        if (!isChangingConfigurations) model.onHidden()
        super.onStop()
    }
}
