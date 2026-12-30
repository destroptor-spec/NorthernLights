package app.norsona

import android.net.Uri
import android.os.SystemClock
import androidx.annotation.OptIn
import androidx.media3.common.C
import androidx.media3.common.MediaItem
import androidx.media3.common.MediaMetadata
import androidx.media3.common.MimeTypes
import androidx.media3.common.util.UnstableApi
import androidx.media3.datasource.DataSpec
import androidx.media3.datasource.HttpDataSource
import androidx.media3.datasource.ResolvingDataSource
import androidx.media3.exoplayer.upstream.DefaultLoadErrorHandlingPolicy
import androidx.media3.exoplayer.upstream.LoadErrorHandlingPolicy
import java.io.IOException
import java.net.URL
import java.util.concurrent.ConcurrentHashMap
import kotlin.concurrent.thread
import kotlin.math.min

/**
 * Turns `norsona://hls/<track>?quality=auto` and `norsona://direct/<track>` into
 * real addresses at the moment they are loaded, so a queue made hours ago
 * never holds an old address or a token.
 *
 * Media tokens last 15 minutes. HLS playlists copy theirs into every segment
 * address, so a long song would outlive its token. The token is swapped for a
 * valid one on each request instead, which keeps the short lifetime.
 */
@OptIn(UnstableApi::class)
class NorsonaMedia(private val credentials: Credentials, private val network: NetworkState) : ResolvingDataSource.Resolver {
    private val opened = ConcurrentHashMap<String, Playable>()
    private var token: String? = null
    private var tokenGoodUntil = 0L

    private fun api(): NorsonaApi {
        // Signed in a moment ago, and the key is on its way: tried again shortly, as after a network failure.
        if (credentials.appKey == null) throw IOException("The player has no key yet")
        return NorsonaApi(credentials.server!!) { credentials.appKey }
    }

    /** What the server said when this track was last opened. */
    fun factsOf(trackId: String): Playable? = opened[trackId]

    override fun resolveDataSpec(dataSpec: DataSpec): DataSpec {
        val uri = dataSpec.uri
        if (uri.scheme != SCHEME) {
            return if (uri.getQueryParameter("token") == null) dataSpec else dataSpec.withUri(uri.withToken(currentToken()))
        }
        if (uri.host == ART) {
            return dataSpec.withUri(Uri.parse("${credentials.server}/api/v1/artwork/${uri.pathSegments.single()}"))
                .withAdditionalHeaders(mapOf("Authorization" to "Bearer ${credentials.appKey}"))
        }
        // Wi-Fi went away under an original that Auto chose. What is held plays on, and NorsonaPlayer takes a stream before it runs out.
        if (uri.getQueryParameter(BY_AUTO) != null && network.metered) throw IOException("An original file waits for Wi-Fi")
        val trackId = uri.pathSegments.single()
        val playable = try {
            api().playable(trackId, uri.getQueryParameter("quality") ?: "auto", direct = uri.host == DIRECT)
        } catch (error: ApiException) {
            // Said the way a media address would say it, so one rule covers both.
            throw HttpDataSource.InvalidResponseCodeException(error.status, error.code, error, emptyMap(), dataSpec, ByteArray(0))
        }
        opened[trackId] = playable
        keepToken(playable.token)
        return dataSpec.withUri(Uri.parse(playable.url))
    }

    /** Has the server begin this song's Auto stream, which it makes from the start, so it is there when the player changes over. */
    fun warm(trackId: String) = thread(name = "warm") {
        // Should this fail, the changeover only takes longer.
        val asked = runCatching { URL(api().playable(trackId, "auto", direct = false).url).openStream().close() }
        BuildHooks.log("warmed", "ok" to asked.isSuccess)
    }

    @Synchronized
    fun forgetToken() {
        token = null
    }

    @Synchronized
    private fun keepToken(value: String) {
        token = value
        // Counted on the phone's running clock: its wall clock may be wrong.
        tokenGoodUntil = SystemClock.elapsedRealtime() + TOKEN_USE_MS
    }

    @Synchronized
    private fun currentToken(): String {
        token?.takeIf { SystemClock.elapsedRealtime() < tokenGoodUntil }?.let { return it }
        return api().mediaToken().also(::keepToken)
    }

    private fun Uri.withToken(value: String): Uri {
        val builder = buildUpon().clearQuery()
        for (name in queryParameterNames) builder.appendQueryParameter(name, if (name == "token") value else getQueryParameter(name))
        return builder.build()
    }

    companion object {
        private const val SCHEME = "norsona"
        private const val HLS = "hls"
        private const val DIRECT = "direct"
        private const val ART = "art"
        const val BY_AUTO = "auto"
        private const val TOKEN_USE_MS = 14 * 60_000L

        /** @param originalByAuto the quality is Auto, and it takes the original file for this song */
        fun item(track: Track, quality: String, originalByAuto: Boolean = false): MediaItem {
            val direct = originalByAuto || quality == "source" && canPlayFile(track)
            val uri = Uri.Builder().scheme(SCHEME).authority(if (direct) DIRECT else HLS).appendPath(track.id)
            if (!direct) uri.appendQueryParameter("quality", quality)
            if (originalByAuto) uri.appendQueryParameter(BY_AUTO, "1")
            return MediaItem.Builder()
                .setMediaId(track.id)
                .setTag(track)
                .setUri(uri.build())
                .setMimeType(if (direct) null else MimeTypes.APPLICATION_M3U8)
                .setMediaMetadata(
                    MediaMetadata.Builder().setTitle(track.title).setArtist(track.artist).setAlbumTitle(track.album)
                        .setArtworkUri(track.artHash?.let { Uri.Builder().scheme(SCHEME).authority(ART).appendPath(it).build() })
                        .build(),
                )
                .build()
        }

        /** Files Android can't decode everywhere (WMA, AIFF, Apple Lossless) come as a stream from the server instead. */
        fun canPlayFile(track: Track): Boolean {
            val format = track.format?.lowercase() ?: return true
            if (listOf("asf", "wma", "aif").any(format::contains)) return false
            return !(track.lossless && listOf("m4a", "mp4", "isom", "alac").any(format::contains))
        }
    }
}

/** Auto chose the original file for this song. */
val MediaItem.isOriginalByAuto: Boolean get() = localConfiguration?.uri?.getQueryParameter(NorsonaMedia.BY_AUTO) != null

/** The queue entry this item was made from. */
val MediaItem.track: Track? get() = localConfiguration?.tag as? Track

/**
 * What to do when a load fails:
 * - The network is gone or the server is restarting: keep trying. The buffer plays on.
 * - The server fails on this very song (500): a few tries, then say so.
 * - The token was refused: get a new one and try again.
 * - A segment is missing (404): the server dropped the stream after a long
 *   pause. Trying again can't help, so let it fail and [NorsonaPlayer] opens the
 *   song again where it was.
 */
@OptIn(UnstableApi::class)
class NorsonaLoadErrors(private val media: NorsonaMedia) : DefaultLoadErrorHandlingPolicy() {

    override fun getMinimumLoadableRetryCount(dataType: Int) = Int.MAX_VALUE

    override fun getRetryDelayMsFor(info: LoadErrorHandlingPolicy.LoadErrorInfo): Long {
        val status = info.exception.httpStatus()
        return when {
            status == 401 && info.errorCount <= 2 -> { media.forgetToken(); 0 }
            status != null && status < 500 && status != 408 && status != 429 -> C.TIME_UNSET
            status == 500 && info.errorCount >= SERVER_TRIES -> C.TIME_UNSET
            status == null && info.exception.isBadMedia() -> C.TIME_UNSET
            else -> min(500L * info.errorCount, 5_000L)
        }
    }

    // The default tries another quality after a 404. The whole stream is gone, so that only wastes time.
    override fun getFallbackSelectionFor(
        options: LoadErrorHandlingPolicy.FallbackOptions,
        info: LoadErrorHandlingPolicy.LoadErrorInfo,
    ): LoadErrorHandlingPolicy.FallbackSelection? = null

    private companion object {
        const val SERVER_TRIES = 5
    }

    private fun IOException.isBadMedia() =
        this is androidx.media3.common.ParserException || this is java.io.FileNotFoundException
}

@OptIn(UnstableApi::class)
fun Throwable.httpStatus(): Int? =
    generateSequence(this) { it.cause }.filterIsInstance<HttpDataSource.InvalidResponseCodeException>().firstOrNull()?.responseCode
