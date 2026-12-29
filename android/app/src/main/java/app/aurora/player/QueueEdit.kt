package app.aurora.player

/** Turns the queue the player holds into the one the screens show, touching only what changed. */
object QueueEdit {
    /** Put `new[newFrom, newTo)` in place of the player's items `[from, to)`. */
    data class Replace(val from: Int, val to: Int, val newFrom: Int, val newTo: Int)

    /**
     * The edits in the order to make them, or null when the track that plays is
     * not in the new queue. That track is never touched, and the next one only
     * when it changed, so what is already loaded of it stays.
     */
    fun between(old: List<String>, new: List<String>, playing: Int): List<Replace>? {
        val current = old.getOrNull(playing) ?: return null
        val moved = new.indexOf(current)
        if (moved < 0) return null
        // After it first: that doesn't move what is before it.
        return listOfNotNull(
            changed(old, playing + 1, old.size, new, moved + 1, new.size),
            changed(old, 0, playing, new, 0, moved),
        )
    }

    private fun changed(old: List<String>, oldFrom: Int, oldTo: Int, new: List<String>, newFrom: Int, newTo: Int): Replace? {
        var start = 0
        while (oldFrom + start < oldTo && newFrom + start < newTo && old[oldFrom + start] == new[newFrom + start]) start++
        var end = 0
        while (oldTo - end > oldFrom + start && newTo - end > newFrom + start && old[oldTo - end - 1] == new[newTo - end - 1]) end++
        return Replace(oldFrom + start, oldTo - end, newFrom + start, newTo - end).takeUnless { it.from == it.to && it.newFrom == it.newTo }
    }
}
