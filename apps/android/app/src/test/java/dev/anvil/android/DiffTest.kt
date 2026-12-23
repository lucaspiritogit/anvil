package dev.anvil.android

import dev.anvil.android.protocol.DiffLine
import dev.anvil.android.protocol.DiffLineKind
import dev.anvil.android.protocol.parsePatch
import org.junit.Assert.assertEquals
import org.junit.Test

class DiffTest {
    @Test
    fun `reads hunks with line numbers and dashes inside content`() {
        val file = parsePatch(
            """
            diff --git a/notes.sql b/notes.sql
            index 1111111..2222222 100644
            --- a/notes.sql
            +++ b/notes.sql
            @@ -10,3 +10,3 @@ select
             keep
            --- old comment
            +++ new comment
             end
            \ No newline at end of file
            """.trimIndent() + "\n",
        ).single()
        assertEquals("notes.sql", file.path)
        assertEquals(1, file.additions)
        assertEquals(1, file.deletions)
        assertEquals(
            listOf(
                DiffLine(DiffLineKind.Hunk, "@@ -10,3 +10,3 @@ select"),
                DiffLine(DiffLineKind.Context, "keep", 10, 10),
                DiffLine(DiffLineKind.Removed, "-- old comment", oldLine = 11),
                DiffLine(DiffLineKind.Added, "++ new comment", newLine = 11),
                DiffLine(DiffLineKind.Context, "end", 12, 12),
                DiffLine(DiffLineKind.Meta, "No newline at end of file"),
            ),
            file.lines,
        )
    }

    @Test
    fun `describes new, deleted, renamed, binary and quoted files`() {
        val files = parsePatch(
            """
            diff --git a/new.txt b/new.txt
            new file mode 100644
            index 0000000..1111111
            --- /dev/null
            +++ b/new.txt
            @@ -0,0 +1 @@
            +hello
            diff --git a/gone.txt b/gone.txt
            deleted file mode 100644
            --- a/gone.txt
            +++ /dev/null
            @@ -1 +0,0 @@
            -bye
            diff --git a/old name.txt b/new name.txt
            similarity index 100%
            rename from old name.txt
            rename to new name.txt
            diff --git a/logo.png b/logo.png
            index 1111111..2222222 100644
            Binary files a/logo.png and b/logo.png differ
            diff --git "a/caf\303\251.txt" "b/caf\303\251.txt"
            new file mode 100644
            """.trimIndent(),
        )
        assertEquals(listOf("new.txt", "gone.txt", "new name.txt", "logo.png", "café.txt"), files.map { it.path })
        assertEquals(listOf("New file", "Deleted", "Renamed from old name.txt", "Binary file", "New file"), files.map { it.note })
        assertEquals(1, files[0].additions)
        assertEquals(1, files[1].deletions)
        assertEquals(emptyList<Any>(), parsePatch(""))
    }
}
