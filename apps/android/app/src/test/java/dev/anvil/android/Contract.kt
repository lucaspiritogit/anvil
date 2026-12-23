package dev.anvil.android

import dev.anvil.android.protocol.AnvilJson
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive

object Contract {
    private fun load(name: String): JsonArray =
        AnvilJson.parseToJsonElement(javaClass.getResource("/contract/$name.json")!!.readText()).jsonArray

    private fun JsonObject.text(key: String) = getValue(key).jsonPrimitive.content

    val requests: List<JsonObject> = load("requests").map { it.jsonObject }

    fun request(name: String): JsonObject = requests.single { it.text("name") == name }

    fun response(name: String): JsonElement =
        load("responses").map { it.jsonObject }.single { it.text("name") == name }.getValue("value")

    fun event(channel: String): JsonElement =
        load("events").map { it.jsonObject }.first { it.text("channel") == channel }.getValue("payload")
}
