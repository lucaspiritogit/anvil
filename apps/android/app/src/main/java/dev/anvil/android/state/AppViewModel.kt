package dev.anvil.android.state

import android.app.Application
import android.content.Context
import androidx.core.content.edit
import androidx.lifecycle.AndroidViewModel
import androidx.lifecycle.viewModelScope
import dev.anvil.android.net.HttpAnvilApi
import dev.anvil.android.protocol.serverAddress
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow

data class Session(val address: String, val store: AnvilStore)

class AppViewModel(application: Application) : AndroidViewModel(application) {
    private val preferences = application.getSharedPreferences("server", Context.MODE_PRIVATE)
    private val mutableSession = MutableStateFlow<Session?>(null)
    val session: StateFlow<Session?> = mutableSession.asStateFlow()

    private var visible = false

    val savedAddress: String get() = preferences.getString(ADDRESS, null).orEmpty()

    init {
        savedAddress.takeIf { it.isNotEmpty() && preferences.getBoolean(CONNECTED, false) }?.let(::open)
    }

    suspend fun connect(typed: String) {
        val address = serverAddress(typed)
        HttpAnvilApi(address).health()
        preferences.edit {
            putString(ADDRESS, address)
            putBoolean(CONNECTED, true)
        }
        open(address)
    }

    fun disconnect() {
        preferences.edit { putBoolean(CONNECTED, false) }
        mutableSession.value?.store?.stop()
        mutableSession.value = null
    }

    fun onVisible() {
        visible = true
        mutableSession.value?.store?.start()
    }

    fun onHidden() {
        visible = false
        mutableSession.value?.store?.stop()
    }

    private fun open(address: String) {
        mutableSession.value?.store?.stop()
        val store = AnvilStore(HttpAnvilApi(address), viewModelScope)
        mutableSession.value = Session(address, store)
        if (visible) store.start()
    }

    private companion object {
        const val ADDRESS = "address"
        const val CONNECTED = "connected"
    }
}
