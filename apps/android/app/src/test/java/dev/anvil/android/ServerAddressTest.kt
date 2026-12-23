package dev.anvil.android

import dev.anvil.android.protocol.InvalidServerAddress
import dev.anvil.android.protocol.serverAddress
import org.junit.Assert.assertEquals
import org.junit.Assert.assertThrows
import org.junit.Test

class ServerAddressTest {
    @Test
    fun `normalizes addresses copied from Anvil`() {
        assertEquals("https://box.example.ts.net", serverAddress(" https://Box.example.ts.net/ "))
        assertEquals("https://box.example.ts.net:8443", serverAddress("https://box.example.ts.net:8443"))
        assertEquals("https://box.example.ts.net", serverAddress("https://box.example.ts.net:443"))
        assertEquals("https://box.example.ts.net", serverAddress("box.example.ts.net"))
        assertEquals("http://127.0.0.1:4780", serverAddress("http://127.0.0.1:4780"))
    }

    @Test
    fun `rejects addresses that are not a private HTTPS origin`() {
        for (value in listOf(
            "", "   ", "http://box.example.ts.net", "http://192.168.1.4:4780", "ftp://box.example.ts.net",
            "https://user:secret@box.example.ts.net", "https://box.example.ts.net/tasks",
            "https://box.example.ts.net?a=1", "https://box.example.ts.net#top", "https://", "https://box:99999", "not a url",
        )) {
            assertThrows(value, InvalidServerAddress::class.java) { serverAddress(value) }
        }
    }
}
