package dev.anvil.android.protocol

import java.io.ByteArrayOutputStream
import kotlinx.serialization.Serializable

@Serializable
data class TaskCommit(val sha: String, val subject: String)

@Serializable
data class TaskDiff(val patch: String, val commits: List<TaskCommit>)

enum class DiffLineKind { Hunk, Context, Added, Removed, Meta }

data class DiffLine(val kind: DiffLineKind, val text: String, val oldLine: Int? = null, val newLine: Int? = null)

data class DiffFile(
    val path: String,
    val note: String?,
    val lines: List<DiffLine>,
    val additions: Int,
    val deletions: Int,
)

private val hunkHeader = Regex("^@@ -(\\d+)(?:,(\\d+))? \\+(\\d+)(?:,(\\d+))? @@")

fun parsePatch(patch: String): List<DiffFile> {
    val files = mutableListOf<DiffFile>()
    var current: FileBuilder? = null
    var oldLine = 0
    var newLine = 0
    var oldLeft = 0
    var newLeft = 0
    for (line in patch.lineSequence()) {
        val file = current
        if (file != null && (oldLeft > 0 || newLeft > 0)) {
            when (line.firstOrNull()) {
                '+' -> { file.lines += DiffLine(DiffLineKind.Added, line.drop(1), newLine = newLine++); newLeft-- }
                '-' -> { file.lines += DiffLine(DiffLineKind.Removed, line.drop(1), oldLine = oldLine++); oldLeft-- }
                '\\' -> file.lines += DiffLine(DiffLineKind.Meta, line.drop(2))
                else -> {
                    file.lines += DiffLine(DiffLineKind.Context, line.drop(1), oldLine++, newLine++)
                    oldLeft--
                    newLeft--
                }
            }
            continue
        }
        if (line.startsWith("diff --git ")) {
            file?.let { files += it.build() }
            current = FileBuilder(line.removePrefix("diff --git "))
            continue
        }
        if (file == null) continue
        val hunk = hunkHeader.find(line)
        when {
            hunk != null -> {
                val (oldStart, oldCount, newStart, newCount) = hunk.destructured
                oldLine = oldStart.toInt()
                newLine = newStart.toInt()
                oldLeft = oldCount.ifEmpty { "1" }.toInt()
                newLeft = newCount.ifEmpty { "1" }.toInt()
                file.lines += DiffLine(DiffLineKind.Hunk, line)
            }
            line.startsWith("--- ") -> patchPath(line.drop(4))?.let { file.oldPath = it }
            line.startsWith("+++ ") -> patchPath(line.drop(4))?.let { file.newPath = it }
            line.startsWith("rename from ") -> { file.oldPath = unquote(line.removePrefix("rename from ")); file.renamed = true }
            line.startsWith("rename to ") -> file.newPath = unquote(line.removePrefix("rename to "))
            line.startsWith("new file mode ") -> file.note = "New file"
            line.startsWith("deleted file mode ") -> file.note = "Deleted"
            line.startsWith("new mode ") -> file.note = "Mode changed"
            line.startsWith("Binary files ") || line == "GIT binary patch" -> file.binary = true
            line.startsWith("\\") -> file.lines += DiffLine(DiffLineKind.Meta, line.drop(2))
        }
    }
    current?.let { files += it.build() }
    return files
}

private class FileBuilder(private val header: String) {
    var oldPath: String? = null
    var newPath: String? = null
    var note: String? = null
    var renamed = false
    var binary = false
    val lines = mutableListOf<DiffLine>()

    fun build() = DiffFile(
        path = newPath ?: oldPath ?: headerPath(header),
        note = listOfNotNull(if (renamed) "Renamed from $oldPath" else note, if (binary) "Binary file" else null)
            .joinToString(" · ").ifEmpty { null },
        lines = lines,
        additions = lines.count { it.kind == DiffLineKind.Added },
        deletions = lines.count { it.kind == DiffLineKind.Removed },
    )
}

private fun headerPath(header: String): String {
    if (header.endsWith("\"")) {
        val start = header.lastIndexOf(" \"")
        if (start >= 0) return unquote(header.substring(start + 1)).removePrefix("b/")
    }
    val middle = header.length / 2
    return if (header.getOrNull(middle) == ' ') header.substring(middle + 1).removePrefix("b/") else header.substringAfterLast(" b/")
}

private fun patchPath(value: String): String? {
    val path = unquote(value.trimEnd('\t'))
    return if (path == "/dev/null") null else path.drop(2)
}

private fun unquote(value: String): String {
    if (value.length < 2 || !value.startsWith("\"") || !value.endsWith("\"")) return value
    val bytes = ByteArrayOutputStream()
    var index = 1
    while (index < value.length - 1) {
        val char = value[index]
        if (char != '\\') {
            val end = index + Character.charCount(value.codePointAt(index))
            bytes.write(value.substring(index, end).encodeToByteArray())
            index = end
            continue
        }
        val octal = value.substring(index + 1, minOf(index + 4, value.length - 1))
        if (octal.length == 3 && octal.all { it in '0'..'7' }) {
            bytes.write(octal.toInt(8))
            index += 4
        } else {
            bytes.write(
                when (val escaped = value[index + 1]) {
                    'n' -> '\n'.code
                    't' -> '\t'.code
                    'r' -> '\r'.code
                    else -> escaped.code
                },
            )
            index += 2
        }
    }
    return bytes.toByteArray().decodeToString()
}

fun hasDiff(task: Task): Boolean = when {
    task.deliveryStatus == "reviewable" || task.deliveryStatus == "approved" -> true
    task.status == "pending" && task.error == null -> false
    task.isLocal -> !task.reviewPaths.isNullOrEmpty()
    else -> task.baseCommit != null && task.headCommit != null && task.filesChanged > 0
}

fun canShip(task: Task): Boolean =
    task.settledAt == null && task.deliveryStatus == "reviewable" && task.status != "running"

fun diffRevision(task: Task): String =
    listOf(task.id, task.baseCommit, task.headCommit, task.reviewPaths?.joinToString(), task.endedAt.takeIf { task.isLocal }).joinToString("|")
