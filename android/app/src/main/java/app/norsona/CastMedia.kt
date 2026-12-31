package app.norsona

import android.net.Uri
import com.google.android.gms.cast.MediaInfo
import com.google.android.gms.cast.MediaLoadRequestData
import com.google.android.gms.cast.MediaMetadata
import com.google.android.gms.cast.MediaQueueData
import com.google.android.gms.cast.MediaQueueItem
import com.google.android.gms.cast.MediaStatus
import com.google.android.gms.common.images.WebImage
import org.json.JSONObject

/** Norsona's receiver adds the private LOAD credential to HLS requests.
 * Google's default receiver needs a self-contained URL, as in the browser. */
class CastMedia(private val server: String, private val token: String, private val clientId: String, private val custom: Boolean) {
    fun items(tracks: List<Track>, quality: String, art: Map<String, String>): List<MediaQueueItem> = tracks.map { track ->
        val metadata = MediaMetadata(MediaMetadata.MEDIA_TYPE_MUSIC_TRACK).apply {
            putString(MediaMetadata.KEY_TITLE, track.title)
            putString(MediaMetadata.KEY_ARTIST, track.artist)
            putString(MediaMetadata.KEY_ALBUM_TITLE, track.album)
            art[track.artHash]?.let { addImage(WebImage(Uri.parse(server + it))) }
        }
        val address = if (custom) CastQueue.stream(server, track.id, quality)
            else "$server/api/v1/media/tracks/${Uri.encode(track.id)}?token=${Uri.encode(token)}"
        val media = MediaInfo.Builder(address)
            .setContentType(if (custom) "application/vnd.apple.mpegurl" else CastQueue.directMime(track.format))
            .setStreamType(MediaInfo.STREAM_TYPE_BUFFERED)
            .setMetadata(metadata)
            .setCustomData(JSONObject().put("queueEntryId", track.entryId).put("codec", if (custom) "aac" else null))
            .build()
        MediaQueueItem.Builder(media).setAutoplay(true).build()
    }

    fun load(items: List<MediaQueueItem>, position: Long, playing: Boolean, repeat: String): MediaLoadRequestData {
        val queue = MediaQueueData.Builder().setItems(items).setStartIndex(0).setStartTime(position)
            .setRepeatMode(repeatMode(repeat)).build()
        return MediaLoadRequestData.Builder()
            .setMediaInfo(items.first().media).setQueueData(queue)
            .setAutoplay(playing).setCurrentTime(position)
            .apply { if (custom) setCustomData(JSONObject().put("token", token).put("castingClientId", clientId)) }
            .build()
    }

    companion object {
        // Repeat all is handled by wrapping the sender window. Never loop a partial album.
        fun repeatMode(repeat: String) = if (repeat == "one") MediaStatus.REPEAT_MODE_REPEAT_SINGLE else MediaStatus.REPEAT_MODE_REPEAT_OFF
    }
}
