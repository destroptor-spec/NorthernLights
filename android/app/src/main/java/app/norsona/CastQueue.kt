package app.norsona

import java.net.URI
import java.net.URLEncoder

/** Sender rules shared by the first LOAD and later queue inserts. */
object CastQueue {
    const val MAX_BYTES = 24 * 1024
    const val MAX_ITEMS = 30
    const val INSERT_LIMIT = 20

    fun quality(preset: String) = when (preset) {
        "64k", "160k", "320k" -> preset
        else -> "128k" // Auto and Source both use the receiver's fixed AAC path.
    }

    fun directMime(format: String?) = when (format?.lowercase()) {
        "flac" -> "audio/flac"
        "mp4", "m4a", "mp4/m4a" -> "audio/mp4"
        "ogg", "opus" -> "audio/ogg"
        "wav", "wave" -> "audio/wav"
        "adts", "aac" -> "audio/aac"
        "wma" -> "audio/x-ms-wma"
        else -> "audio/mpeg"
    }

    fun reachableOrigin(server: String): Boolean {
        val uri = runCatching { URI(server) }.getOrNull() ?: return false
        val host = uri.host?.lowercase()?.trimEnd('.') ?: return false
        return uri.scheme == "https" && host !in setOf("localhost", "0.0.0.0", "[::1]") &&
            !host.startsWith("127.") && !host.endsWith(".localhost")
    }

    fun stream(server: String, id: String, preset: String): String {
        val segment = URLEncoder.encode(id, "UTF-8").replace("+", "%20")
        return "$server/api/stream/$segment/playlist.m3u8?quality=${quality(preset)}&codec=aac"
    }

    /** At most one occurrence of each entry, even for repeat all. */
    fun window(order: List<Track>, entryId: String, repeat: String): List<Track> {
        val at = order.indexOfFirst { it.entryId == entryId }
        if (at < 0) return emptyList()
        val count = minOf(MAX_ITEMS, if (repeat == "all") order.size else order.size - at)
        return List(count) { order[(at + it) % order.size] }
    }

    /** The song before (-1) or after (1) this one. */
    fun neighbour(order: List<Track>, entryId: String?, by: Int, repeatsAll: Boolean): Track? {
        val at = order.indexOfFirst { it.entryId == entryId }
        if (at < 0) return null
        return if (repeatsAll) order[(at + by).mod(order.size)] else order.getOrNull(at + by)
    }

    /** Leave the playing item and matching successors alone. SDK item IDs are scoped to one load. */
    data class Edit(val remove: List<Int>, val append: List<Track>)

    fun inferEntry(loaded: List<String>, itemIds: IntArray, currentId: Int, changing: Boolean): String? {
        if (changing || itemIds.size != loaded.size) return null
        return loaded.getOrNull(itemIds.indexOf(currentId))
    }

    fun edit(loaded: List<String>, itemIds: List<Int>, currentId: Int, desired: List<Track>): Edit? {
        val at = itemIds.indexOf(currentId)
        if (at < 0 || itemIds.size != loaded.size || desired.firstOrNull()?.entryId != loaded[at]) return null
        var keep = 1
        while (at + keep < loaded.size && keep < desired.size && loaded[at + keep] == desired[keep].entryId) keep++
        val remove = itemIds.take((at - 10).coerceAtLeast(0)) + itemIds.drop(at + keep)
        val append = if (keep <= 5 || at + keep < loaded.size) desired.drop(keep).take(INSERT_LIMIT) else emptyList()
        return Edit(remove, append)
    }
}

/** A position that counts on by itself while the music runs. */
class PlayClock(private val now: () -> Long) {
    private var position = 0L
    private var since: Long? = null

    fun set(at: Long, running: Boolean) {
        position = at.coerceAtLeast(0)
        since = if (running) now() else null
    }

    fun read(duration: Long): Long {
        val at = position + (since?.let { now() - it } ?: 0)
        return if (duration > 0) at.coerceAtMost(duration) else at
    }
}
