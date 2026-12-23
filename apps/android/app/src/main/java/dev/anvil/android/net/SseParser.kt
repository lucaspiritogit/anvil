package dev.anvil.android.net

class SseParser {
    private val data = StringBuilder()
    private var hasData = false

    fun line(line: String): String? {
        if (line.isEmpty()) {
            if (!hasData) return null
            val message = data.toString()
            data.setLength(0)
            hasData = false
            return message
        }
        if (!line.startsWith("data:")) return null
        if (hasData) data.append('\n')
        data.append(line.substring(5).removePrefix(" "))
        hasData = true
        return null
    }
}
