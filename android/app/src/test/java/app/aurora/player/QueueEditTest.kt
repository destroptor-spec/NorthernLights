package app.aurora.player

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Test

class QueueEditTest {
    /** Makes the edits as the player does, noting whether the entry in `keep` was ever taken out. */
    private fun apply(old: String, new: String, playing: Int, keep: Char): String {
        val from = old.map(Char::toString)
        val to = new.map(Char::toString)
        val queue = from.toMutableList()
        for (edit in QueueEdit.between(from, to, playing)!!) {
            assertFalse("$keep was replaced", queue.subList(edit.from, edit.to).contains(keep.toString()))
            repeat(edit.to - edit.from) { queue.removeAt(edit.from) }
            queue.addAll(edit.from, to.subList(edit.newFrom, edit.newTo))
        }
        return queue.joinToString("")
    }

    @Test fun `nothing changed`() = assertEquals(emptyList<QueueEdit.Replace>(), QueueEdit.between(listOf("a", "b"), listOf("a", "b"), 0))
    @Test fun `added to the end`() = assertEquals("abcd", apply("abc", "abcd", 1, keep = 'c'))
    @Test fun `play next`() = assertEquals("abxc", apply("abc", "abxc", 1, keep = 'b'))
    @Test fun `removed from both sides`() = assertEquals("bcd", apply("abcxd", "bcd", 2, keep = 'c'))
    @Test fun `shuffled around the track that plays`() = assertEquals("dcabe", apply("abcde", "dcabe", 2, keep = 'c'))
    @Test fun `moved later in the queue, the next track stays loaded`() = assertEquals("abcfde", apply("abcdef", "abcfde", 1, keep = 'c'))
    @Test fun `another queue`() = assertNull(QueueEdit.between(listOf("a", "b"), listOf("c"), 0))
    @Test fun `an empty player`() = assertNull(QueueEdit.between(emptyList(), listOf("a"), 0))
}
