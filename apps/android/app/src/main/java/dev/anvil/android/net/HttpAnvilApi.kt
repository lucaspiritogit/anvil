package dev.anvil.android.net

import dev.anvil.android.protocol.AnvilJson
import dev.anvil.android.protocol.ServerHealth
import java.io.IOException
import java.util.concurrent.TimeUnit
import kotlin.coroutines.resume
import kotlin.coroutines.resumeWithException
import kotlinx.coroutines.channels.awaitClose
import kotlinx.coroutines.channels.trySendBlocking
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.callbackFlow
import kotlinx.coroutines.suspendCancellableCoroutine
import kotlinx.serialization.SerializationException
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.contentOrNull
import okhttp3.Call
import okhttp3.Callback
import okhttp3.ConnectionPool
import okhttp3.MediaType
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody
import okhttp3.Response
import okio.BufferedSink

private val jsonMediaType = "application/json".toMediaType()

private class OneShotJson(private val bytes: ByteArray) : RequestBody() {
    override fun contentType(): MediaType = jsonMediaType
    override fun contentLength(): Long = bytes.size.toLong()
    override fun isOneShot(): Boolean = true
    override fun writeTo(sink: BufferedSink) {
        sink.write(bytes)
    }
}

class HttpAnvilApi(private val address: String) : AnvilApi {
    private val reads = OkHttpClient.Builder()
        .connectTimeout(15, TimeUnit.SECONDS)
        .followRedirects(false)
        .build()

    private val writes = reads.newBuilder()
        .connectionPool(ConnectionPool(0, 1, TimeUnit.SECONDS))
        .build()

    private val stream = reads.newBuilder()
        .readTimeout(45, TimeUnit.SECONDS)
        .build()

    override suspend fun health(): ServerHealth {
        val request = Request.Builder().url("$address/health").build()
        val (status, body) = reads.newCall(request).text("Could not reach Anvil at this address.")
        val health = try {
            AnvilJson.decodeFromString<ServerHealth>(body)
        } catch (_: SerializationException) {
            throw ConnectionException("This address did not answer as an Anvil server (HTTP $status).")
        }
        if (status != 200 || !health.ok || health.service != "anvil") {
            throw ConnectionException("This address did not answer as an Anvil server (HTTP $status).")
        }
        return health
    }

    override suspend fun invoke(request: RpcRequest): JsonElement {
        val payload = buildJsonObject {
            put("channel", JsonPrimitive(request.channel))
            request.input?.let { put("input", it) }
        }.toString().encodeToByteArray()
        val call = (if (request.readOnly) reads else writes).newBuilder()
            .readTimeout(request.timeoutSeconds, TimeUnit.SECONDS)
            .build()
            .newCall(Request.Builder().url("$address/rpc").post(OneShotJson(payload)).build())
        val lost = if (request.readOnly) "Could not reach Anvil."
        else "The connection dropped before Anvil answered. Check the task before trying again."
        val (status, body) = call.text(lost)
        val result = try {
            AnvilJson.parseToJsonElement(body)
        } catch (_: SerializationException) {
            throw RpcException("Anvil request failed ($status).", status)
        }
        if (status !in 200..299) {
            val message = ((result as? JsonObject)?.get("error") as? JsonPrimitive)?.contentOrNull
            throw RpcException(message ?: "Anvil request failed ($status).", status)
        }
        return result
    }

    override fun events(): Flow<StreamSignal> = callbackFlow {
        val call = stream.newCall(
            Request.Builder().url("$address/events")
                .header("Accept", "text/event-stream")
                .header("Accept-Encoding", "identity")
                .build(),
        )
        call.enqueue(object : Callback {
            override fun onFailure(call: Call, e: IOException) {
                close(ConnectionException("Could not reach Anvil."))
            }

            override fun onResponse(call: Call, response: Response) {
                response.use {
                    if (response.code != 200) {
                        close(ConnectionException("Anvil refused the live connection (HTTP ${response.code})."))
                        return
                    }
                    trySendBlocking(StreamSignal.Opened)
                    try {
                        val source = response.body.source()
                        val parser = SseParser()
                        while (true) {
                            val line = source.readUtf8Line() ?: break
                            val message = parser.line(line) ?: continue
                            val signal = decodeSignal(message) ?: continue
                            if (trySendBlocking(signal).isFailure) return
                        }
                        close(ConnectionException("Anvil closed the live connection."))
                    } catch (_: IOException) {
                        close(ConnectionException("Lost the connection to Anvil."))
                    }
                }
            }
        })
        awaitClose { call.cancel() }
    }

    private fun decodeSignal(message: String): StreamSignal? {
        val body = try {
            AnvilJson.parseToJsonElement(message) as? JsonObject
        } catch (_: SerializationException) {
            null
        } ?: return null
        val channel = (body["channel"] as? JsonPrimitive)?.contentOrNull ?: return null
        return StreamSignal.Message(channel, body["payload"] ?: JsonNull)
    }

    private suspend fun Call.text(unreachable: String): Pair<Int, String> = suspendCancellableCoroutine { continuation ->
        continuation.invokeOnCancellation { cancel() }
        enqueue(object : Callback {
            override fun onFailure(call: Call, e: IOException) {
                if (continuation.isActive) continuation.resumeWithException(ConnectionException(unreachable))
            }

            override fun onResponse(call: Call, response: Response) {
                val result = try {
                    response.use { it.code to it.body.string() }
                } catch (_: IOException) {
                    if (continuation.isActive) continuation.resumeWithException(ConnectionException(unreachable))
                    return
                }
                if (continuation.isActive) continuation.resume(result)
            }
        })
    }
}
