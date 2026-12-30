package app.aurora.player

import android.os.SystemClock
import androidx.annotation.OptIn
import androidx.media3.common.C
import androidx.media3.common.Timeline
import androidx.media3.common.TrackGroup
import androidx.media3.common.util.UnstableApi
import androidx.media3.exoplayer.source.MediaSource
import androidx.media3.exoplayer.source.chunk.Chunk
import androidx.media3.exoplayer.source.chunk.MediaChunk
import androidx.media3.exoplayer.source.chunk.MediaChunkIterator
import androidx.media3.exoplayer.trackselection.BaseTrackSelection
import androidx.media3.exoplayer.trackselection.ExoTrackSelection
import androidx.media3.exoplayer.trackselection.FixedTrackSelection
import androidx.media3.exoplayer.upstream.BandwidthMeter

/** Applies [BitrateRules] to one song. A new one is made for every song, so each chooses again. */
@OptIn(UnstableApi::class)
class AuroraTrackSelection(
    group: TrackGroup,
    tracks: IntArray,
    type: Int,
    private val meter: BandwidthMeter,
    private val network: NetworkState,
) : BaseTrackSelection(group, tracks, type) {
    // The base class puts the highest bitrate first. The rules count from the lowest.
    private val bitrates = (length - 1 downTo 0).map { getFormat(it).bitrate }
    private var selected = 0
    private var reason = C.SELECTION_REASON_INITIAL
    private var steppedDownAt = -BitrateRules.HOLD_AFTER_STEP_DOWN_MS
    private var slowSpeed: Long? = null
    private var watched: Watched? = null

    private class Watched(val chunk: Chunk, val firstBytes: Long, val firstAt: Long)

    override fun getSelectedIndex() = length - 1 - selected
    override fun getSelectionReason() = reason
    override fun getSelectionData(): Any? = null
    override fun onPlaybackSpeed(playbackSpeed: Float) = Unit

    override fun updateSelectedTrack(
        playbackPositionUs: Long, bufferedDurationUs: Long, availableDurationUs: Long,
        queue: List<MediaChunk>, mediaChunkIterators: Array<out MediaChunkIterator>,
    ) {
        val now = SystemClock.elapsedRealtime()
        val current = queue.lastOrNull()?.let { rung(it) } ?: if (slowSpeed != null) selected else null
        if (now - steppedDownAt > BitrateRules.HOLD_AFTER_STEP_DOWN_MS) slowSpeed = null
        val speed = if (current == null && network.slowerThanMeasured) 0 else minOf(meter.bitrateEstimate, slowSpeed ?: Long.MAX_VALUE)
        val next = BitrateRules.choose(bitrates, speed, bufferedDurationUs / 1000, current, now - steppedDownAt, network.ceilingBps(), network.weak)
        if (current != null && next < current) steppedDownAt = now
        if (next != selected) reason = C.SELECTION_REASON_ADAPTIVE
        selected = next
    }

    override fun shouldCancelChunkLoad(playbackPositionUs: Long, loadingChunk: Chunk, queue: List<MediaChunk>): Boolean {
        val rung = rung(loadingChunk)
        if (rung <= 0 || loadingChunk.endTimeUs == C.TIME_UNSET) return false
        // After a jump into the middle of a segment, Media3 keeps its quality until the next one. Giving up would only load it again, for ever.
        if (loadingChunk.startTimeUs < playbackPositionUs) return false
        val loaded = loadingChunk.bytesLoaded()
        val now = SystemClock.elapsedRealtime()
        // Start counting at the first data, so a slow server isn't taken for a slow network.
        val since = watched?.takeIf { it.chunk === loadingChunk }
            ?: run { if (loaded > 0) watched = Watched(loadingChunk, loaded, now); return false }
        if (now - since.firstAt < MEASURE_MS) return false
        val speed = (loaded - since.firstBytes) * 8_000 / (now - since.firstAt)
        val abandon = BitrateRules.abandon(
            bitrates[rung], (loadingChunk.endTimeUs - loadingChunk.startTimeUs) / 1000, loaded, speed,
            (loadingChunk.endTimeUs - playbackPositionUs) / 1000,
        )
        if (abandon) {
            slowSpeed = speed
            steppedDownAt = now
        }
        return abandon
    }

    /**
     * A deep buffer filled before the speed was known would keep the whole song
     * at the first guess. Load it again in better quality, except what plays
     * soon, and never where data costs money or the signal is weak.
     */
    override fun evaluateQueueSize(playbackPositionUs: Long, queue: List<MediaChunk>): Int {
        if (network.metered || network.weak || queue.isEmpty()) return queue.size
        val sinceDown = SystemClock.elapsedRealtime() - steppedDownAt
        val best = BitrateRules.choose(bitrates, meter.bitrateEstimate, Long.MAX_VALUE, 0, sinceDown, network.ceilingBps())
        val replaceable = queue.indexOfFirst { rung(it) < best && it.startTimeUs - playbackPositionUs > KEEP_US }
        return if (replaceable == -1) queue.size else replaceable
    }

    private fun rung(chunk: Chunk) = length - 1 - indexOf(chunk.trackFormat).coerceAtLeast(0)

    class Factory(private val network: NetworkState) : ExoTrackSelection.Factory {
        override fun createTrackSelections(
            definitions: Array<out ExoTrackSelection.Definition?>, bandwidthMeter: BandwidthMeter,
            mediaPeriodId: MediaSource.MediaPeriodId, timeline: Timeline,
        ): Array<ExoTrackSelection?> = Array(definitions.size) { index ->
            definitions[index]?.run {
                if (tracks.size == 1) FixedTrackSelection(group, tracks[0], type)
                else AuroraTrackSelection(group, tracks, type, bandwidthMeter, network)
            }
        }
    }

    private companion object {
        const val MEASURE_MS = 1_000L
        const val KEEP_US = 15_000_000L
    }
}
