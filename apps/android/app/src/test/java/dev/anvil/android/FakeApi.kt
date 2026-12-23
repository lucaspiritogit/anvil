package dev.anvil.android

import dev.anvil.android.net.AnvilApi
import dev.anvil.android.net.ConnectionException
import dev.anvil.android.net.RpcRequest
import dev.anvil.android.net.StreamSignal
import dev.anvil.android.protocol.ServerHealth
import kotlinx.coroutines.channels.Channel
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.consumeAsFlow
import kotlinx.coroutines.flow.flow
import kotlinx.serialization.json.JsonElement

class FakeApi : AnvilApi {
    val requests = mutableListOf<RpcRequest>()
    var respond: suspend (RpcRequest) -> JsonElement = { error("Unexpected request: ${it.channel}") }
    var ready = true
    var connections = 0
    private var channel = Channel<StreamSignal>(Channel.UNLIMITED)

    fun send(channelName: String, payload: JsonElement) {
        channel.trySend(StreamSignal.Message(channelName, payload)).getOrThrow()
    }

    fun drop() {
        channel.close(ConnectionException("Lost the connection to Anvil."))
    }

    override suspend fun health() = ServerHealth(ok = true, service = "anvil", ready = ready)

    override suspend fun invoke(request: RpcRequest): JsonElement {
        requests += request
        return respond(request)
    }

    override fun events(): Flow<StreamSignal> = flow {
        connections++
        channel = Channel(Channel.UNLIMITED)
        channel.trySend(StreamSignal.Opened)
        channel.consumeAsFlow().collect { emit(it) }
    }
}
