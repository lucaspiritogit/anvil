package dev.anvil.android.protocol

import java.net.URI
import java.net.URISyntaxException

class InvalidServerAddress(message: String) : Exception(message)

private val loopbackHosts = setOf("127.0.0.1", "localhost")

fun isLoopbackHost(host: String): Boolean = host in loopbackHosts

fun serverAddress(value: String): String {
    val typed = value.trim()
    if (typed.isEmpty()) throw InvalidServerAddress("Enter the HTTPS address shown in Anvil under Settings > Connections.")
    val uri = try {
        URI(if ("://" in typed) typed else "https://$typed")
    } catch (_: URISyntaxException) {
        throw InvalidServerAddress("That address is not valid. Copy the HTTPS address shown by Anvil.")
    }
    val scheme = uri.scheme.lowercase()
    if (scheme != "http" && scheme != "https") throw InvalidServerAddress("The address must start with https://.")
    val host = uri.host?.lowercase() ?: throw InvalidServerAddress("That address is not valid. Copy the HTTPS address shown by Anvil.")
    if (uri.rawUserInfo != null) throw InvalidServerAddress("The address cannot include a username or password.")
    if (uri.rawQuery != null) throw InvalidServerAddress("The address cannot include a query string.")
    if (uri.rawFragment != null) throw InvalidServerAddress("The address cannot include a fragment.")
    if (!uri.rawPath.isNullOrEmpty() && uri.rawPath != "/") throw InvalidServerAddress("The address cannot include a path.")
    if (uri.port > 65535 || uri.port == 0) throw InvalidServerAddress("The port must be between 1 and 65535.")
    if (scheme == "http" && !isLoopbackHost(host)) {
        throw InvalidServerAddress("Anvil has no password, so the app only connects over HTTPS. Use the Tailscale HTTPS address.")
    }
    val defaultPort = if (scheme == "https") 443 else 80
    return if (uri.port == -1 || uri.port == defaultPort) "$scheme://$host" else "$scheme://$host:${uri.port}"
}
