package dev.anvil.android

import dev.anvil.android.net.ConnectionException
import dev.anvil.android.net.HttpAnvilApi
import dev.anvil.android.net.Rpc
import dev.anvil.android.net.RpcException
import dev.anvil.android.net.StreamSignal
import kotlinx.coroutines.flow.take
import kotlinx.coroutines.flow.toList
import kotlinx.coroutines.runBlocking
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonPrimitive
import mockwebserver3.MockResponse
import mockwebserver3.MockWebServer
import mockwebserver3.SocketEffect
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertThrows
import org.junit.Before
import org.junit.Test

class HttpAnvilApiTest {
    private val server = MockWebServer()
    private lateinit var api: HttpAnvilApi

    @Before
    fun start() {
        server.start()
        api = HttpAnvilApi("http://127.0.0.1:${server.port}")
    }

    @After
    fun stop() = server.close()

    private fun reply(code: Int, body: String) = server.enqueue(MockResponse.Builder().code(code).body(body).build())

    @Test
    fun `sends the RPC envelope and reads the result`() = runBlocking {
        reply(200, "null")
        assertEquals(JsonNull, api.invoke(Rpc.selectWorkspace("default")))
        val request = server.takeRequest()
        assertEquals("/rpc", request.target)
        assertEquals("""{"channel":"workspaces:select","input":"default"}""", request.body?.utf8())
        assertEquals("application/json", request.headers["Content-Type"]?.substringBefore(';'))
    }

    @Test
    fun `reports the server's message for a failed RPC`() {
        reply(500, """{"error":"Workspace not found"}""")
        val error = assertThrows(RpcException::class.java) { runBlocking { api.invoke(Rpc.selectWorkspace("gone")) } }
        assertEquals("Workspace not found", error.message)
        assertEquals(500, error.status)
        reply(502, "<html>Bad gateway</html>")
        assertEquals(
            "Anvil request failed (502).",
            assertThrows(RpcException::class.java) { runBlocking { api.invoke(Rpc.snapshot()) } }.message,
        )
    }

    @Test
    fun `never sends a change twice when the connection drops`() {
        server.enqueue(MockResponse.Builder().onRequestBody(SocketEffect.CloseSocket()).build())
        reply(200, "null")
        val error = assertThrows(ConnectionException::class.java) { runBlocking { api.invoke(Rpc.selectWorkspace("default")) } }
        assertEquals("The connection dropped before Anvil answered. Check the task before trying again.", error.message)
        assertEquals(1, server.requestCount)
    }

    @Test
    fun `accepts only an Anvil server`() {
        reply(200, """{"ok":true,"service":"anvil","version":"3.0.0","build":"b","ready":true}""")
        assertEquals("3.0.0", runBlocking { api.health() }.version)
        reply(200, """{"ok":true}""")
        assertThrows(ConnectionException::class.java) { runBlocking { api.health() } }
        reply(200, "<html></html>")
        assertThrows(ConnectionException::class.java) { runBlocking { api.health() } }
        reply(302, "")
        assertThrows(ConnectionException::class.java) { runBlocking { api.health() } }
    }

    @Test
    fun `reads the event stream and reports when it ends`() = runBlocking {
        val body = ": connected\n\ndata: {\"channel\":\"task:deleted\",\"payload\":\"a\"}\n\n: heartbeat\n\ndata: nonsense\n\n" +
            "data: {\"channel\":\"task:deleted\",\ndata: \"payload\":\"b\"}\n\n"
        reply(200, body)
        assertEquals(
            listOf(
                StreamSignal.Opened,
                StreamSignal.Message("task:deleted", JsonPrimitive("a")),
                StreamSignal.Message("task:deleted", JsonPrimitive("b")),
            ),
            api.events().take(3).toList(),
        )
        reply(200, ": connected\n\n")
        assertThrows(ConnectionException::class.java) { runBlocking { api.events().toList() } }
        reply(403, "")
        assertThrows(ConnectionException::class.java) { runBlocking { api.events().toList() } }
        Unit
    }
}
