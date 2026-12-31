package app.norsona

import android.content.Context
import android.os.Handler
import android.os.Looper
import android.os.SystemClock
import androidx.annotation.OptIn
import androidx.media3.common.AudioAttributes
import androidx.media3.common.C
import androidx.media3.common.MediaItem
import androidx.media3.common.PlaybackException
import androidx.media3.common.Player
import androidx.media3.common.util.NetworkTypeObserver
import androidx.media3.common.util.UnstableApi
import androidx.media3.datasource.DefaultHttpDataSource
import androidx.media3.datasource.ResolvingDataSource
import androidx.media3.exoplayer.DefaultLoadControl
import androidx.media3.exoplayer.ExoPlayer
import androidx.media3.exoplayer.source.DefaultMediaSourceFactory
import androidx.media3.exoplayer.trackselection.DefaultTrackSelector
import androidx.media3.exoplayer.upstream.DefaultBandwidthMeter
import kotlin.math.min

/**
 * Norsona's player: a list of upcoming tracks and the few things that can be
 * done to it. It knows nothing about screens, so the web screens, Kotlin
 * screens or Android Auto can all drive it. Main thread only.
 */
@OptIn(UnstableApi::class)
class NorsonaPlayer(context: Context, private val credentials: Credentials) {
    interface Listener {
        /** The track, the position or whether it plays changed; also every few seconds while it plays. */
        fun onChange()
        /** The player gave up on this track. */
        fun onError(track: Track?, httpStatus: Int?)
        fun onSleepTimerEnded()
    }

    var listener: Listener? = null
    private val main = Handler(Looper.getMainLooper())
    val network = NetworkState(context)
    private val media = NorsonaMedia(credentials, network)

    /** Tracks, covers: anything `norsona://`. */
    val dataSource = ResolvingDataSource.Factory(DefaultHttpDataSource.Factory(), media)

    private val early = EarlySpeed()
    private var earlyOn: Int? = null
    private val meter = DefaultBandwidthMeter.Builder(context).setInitialBitrateSupplier { kind -> network.firstGuessBps(kind) }.build().apply {
        addEventListener(main) { loadMs, bytes, speedBps ->
            val kind = NetworkTypeObserver.getInstance(context).networkType
            if (kind != earlyOn) { earlyOn = kind; early.reset() } // the meter starts over then too
            early.add(loadMs, bytes)
            // Never the guess itself: kept and taken a little lower each time, it would shrink with every short visit.
            if (early.meterKnows) network.remember(kind, speedBps)
            // Known within a second of the first song. Next may be pressed right after.
            nextMayBeOriginal()
        }
    }

    val exo: ExoPlayer = ExoPlayer.Builder(context)
        .setLooper(Looper.getMainLooper())
        .setRenderersFactory(NorsonaRenderersFactory(context, { BuildHooks.audioSink(context) }, media::factsOf, ::gainOf))
        .setBandwidthMeter(meter)
        .setTrackSelector(
            DefaultTrackSelector(context, NorsonaTrackSelection.Factory(network)).apply {
                // Norsona's playlists don't state rate or channels. Without this Auto could never change quality.
                parameters = buildUponParameters()
                    .setAllowAudioMixedSampleRateAdaptiveness(true)
                    .setAllowAudioMixedChannelCountAdaptiveness(true)
                    .build()
            },
        )
        .setMediaSourceFactory(
            DefaultMediaSourceFactory(context)
                .setDataSourceFactory(dataSource)
                .setLoadErrorHandlingPolicy(NorsonaLoadErrors(media)),
        )
        .setLoadControl(
            // Music is small: hold minutes, to ride through tunnels and lifts.
            DefaultLoadControl.Builder()
                .setBufferDurationsMs(BUFFER_MS, BUFFER_MS, START_BUFFER_MS, RESUME_BUFFER_MS)
                .setTargetBufferBytes(BUFFER_BYTES)
                .setPrioritizeTimeOverSizeThresholds(false)
                .build(),
        )
        .setAudioAttributes(
            AudioAttributes.Builder().setUsage(C.USAGE_MEDIA).setContentType(C.AUDIO_CONTENT_TYPE_MUSIC).build(),
            /* handleAudioFocus = */ true,
        )
        .setHandleAudioBecomingNoisy(true) // headphones gone: pause, never the speaker
        .setWakeMode(C.WAKE_MODE_NETWORK)
        .build()

    val cast = NativeCast(context, credentials, this)
    val positionMs: Long get() = cast.playback?.position ?: exo.currentPosition

    /** The player that Android's notification and lock screen follow: this phone's, or the Cast device's. */
    var onControls: ((Player) -> Unit)? = null

    fun noteCastTransition(bySkip: Boolean) {
        turn++
        skipped = bySkip
    }

    private var reopenedAt: Pair<String?, Long>? = null

    @Volatile var settings = PlayerSettings()
        set(value) {
            val old = field
            field = value
            exo.repeatMode = when (value.repeat) {
                "one" -> Player.REPEAT_MODE_ONE
                "all" -> Player.REPEAT_MODE_ALL
                else -> Player.REPEAT_MODE_OFF
            }
            cast.playback?.repeatMode(value.repeat)
            if (value.quality != old.quality || value.originalOnAuto != old.originalOnAuto) useQuality()
        }

    val queue: List<Track> get() = cast.playback?.order ?: (0 until exo.mediaItemCount).mapNotNull { exo.getMediaItemAt(it).track }
    val current: Track? get() = cast.playback?.let { remote -> remote.order.find { it.entryId == remote.entryId } } ?: exo.currentMediaItem?.track

    /** Counts up each time a track starts, so one starting over shows too. */
    var turn = 0
        private set

    /** The last track was left with Next in the notification or on a headset. */
    var skipped = false
        private set
    private var commanded = false
    private var lastIndex = 0

    val buffering: Boolean get() = cast.playback?.buffering ?: (exo.playWhenReady && exo.playbackState == Player.STATE_BUFFERING)
    val durationMs: Long get() = cast.playback?.duration ?: exo.duration.takeIf { it != C.TIME_UNSET } ?: 0

    /** In the web screens' words. A call or another app's sound pauses, also when Android ends that pause itself. */
    val phase: String get() = cast.playback?.phase ?: when {
        exo.mediaItemCount == 0 -> "idle"
        exo.playbackState == Player.STATE_ENDED -> "ended"
        exo.playWhenReady && exo.playbackState != Player.STATE_IDLE && exo.playbackSuppressionReason == Player.PLAYBACK_SUPPRESSION_REASON_NONE -> "playing"
        else -> "paused"
    }

    /** The listener's own volume, from 0 to 1. The sleep timer fades below it. */
    var volume = 1f
        set(value) { field = value.coerceIn(0f, 1f); if (sleepEndsAt == null) exo.volume = field }

    private val report = object : Runnable {
        override fun run() {
            if (exo.isPlaying) {
                listener?.onChange()
                nextMayBeOriginal() // the signal may be better now, or a slow original long enough ago
            }
            main.postDelayed(this, REPORT_MS)
        }
    }

    init {
        BuildHooks.attach(context, this)
        exo.addListener(object : Player.Listener {
            override fun onPlayerError(error: PlaybackException) {
                if (!reopenIfStreamWasDropped(error)) listener?.onError(current, error.httpStatus())
            }

            override fun onMediaItemTransition(item: MediaItem?, reason: Int) {
                if (cast.playback != null || swapping) return // the same song, from another address
                turn++
                main.post(chooseNeighbours)
                skipped = reason == Player.MEDIA_ITEM_TRANSITION_REASON_SEEK && !commanded && exo.currentMediaItemIndex > lastIndex
            }

            override fun onEvents(player: Player, events: Player.Events) {
                if (cast.playback != null) return
                lastIndex = exo.currentMediaItemIndex
                if (!watching) watch.run()
                listener?.onChange()
            }
        })
        network.onChange = {
            early.reset()
            if (network.metered && exo.currentMediaItem?.isOriginalByAuto == true) warmStream()
            chooseNeighbours.run()
        }
        main.postDelayed(report, REPORT_MS)
    }

    /** Plays `order[index]`. What is already loaded is used, so the next track starts at once. */
    fun play(order: List<Track>, index: Int, positionMs: Long) {
        if (index !in order.indices) return
        cast.playback?.let { it.load(order, index, positionMs, true); return }
        reopenedAt = null
        commanded = true
        if (edit(order)) { chooseAgain(index); exo.seekTo(index, positionMs) }
        else exo.setMediaItems(order.map(::itemFor), index, positionMs)
        exo.prepare()
        exo.play()
        commanded = false
    }

    /** The queue changed around the track that plays, which plays on. False when that track isn't in it. */
    fun edit(order: List<Track>): Boolean {
        cast.playback?.let { it.edit(order); return true }
        val edits = QueueEdit.between(queue.map { it.entryId }, order.map { it.entryId }, exo.currentMediaItemIndex) ?: return false
        for (edit in edits) {
            exo.replaceMediaItems(edit.from, edit.to, order.subList(edit.newFrom, edit.newTo).map(::itemFor))
        }
        return true
    }

    /** From the next track on; the one that plays keeps its sound. */
    private fun useQuality() {
        val playing = exo.currentMediaItemIndex
        val items = queue.map(::itemFor)
        if (playing + 1 < items.size) exo.replaceMediaItems(playing + 1, items.size, items.subList(playing + 1, items.size))
        if (playing in 1..items.size) exo.replaceMediaItems(0, playing, items.subList(0, playing))
    }

    // --- The original file on Auto: chosen per song, and left again when it can't keep up ---

    private var slowOriginalAt = -BitrateRules.HOLD_AFTER_SLOW_ORIGINAL_MS
    private var swapping = false
    private var watching = false
    private var lowSince: Long? = null
    private var shortSince: Long? = null
    private var warmedTurn = -1

    private val speedBps: Long get() = early.bps?.takeUnless { early.meterKnows } ?: meter.bitrateEstimate

    private fun itemFor(track: Track): MediaItem {
        val original = settings.quality == "auto" && settings.originalOnAuto && NorsonaMedia.canPlayFile(track) && BitrateRules.original(
            track.bitrateBps ?: if (track.lossless) UNKNOWN_LOSSLESS_BPS else UNKNOWN_LOSSY_BPS,
            speedBps, network.metered, network.weak, SystemClock.elapsedRealtime() - slowOriginalAt,
        )
        return NorsonaMedia.item(track, settings.quality, original)
    }

    /** The queue was made on another network, perhaps hours ago. Judged again just before a song's turn. */
    private fun chooseAgain(index: Int) {
        if (index !in 0 until exo.mediaItemCount || index == exo.currentMediaItemIndex) return
        val old = exo.getMediaItemAt(index)
        val new = itemFor(old.track ?: return)
        if (new.localConfiguration?.uri != old.localConfiguration?.uri) exo.replaceMediaItem(index, new)
    }

    /** From a stream to the original at most: the other way would flip back and forth. */
    private fun nextMayBeOriginal() {
        exo.nextMediaItemIndex.takeIf { it != C.INDEX_UNSET && !exo.getMediaItemAt(it).isOriginalByAuto }?.let(::chooseAgain)
    }

    private val chooseNeighbours = Runnable {
        chooseAgain(exo.nextMediaItemIndex)
        chooseAgain(exo.previousMediaItemIndex)
    }

    /** Looks once a second, and only while an original that Auto chose is playing. */
    private val watch = object : Runnable {
        override fun run() {
            watching = exo.playWhenReady && exo.currentMediaItem?.isOriginalByAuto == true && phase != "ended"
            if (!watching) { lowSince = null; shortSince = null; return }
            leaveSlowOriginal()
            main.postDelayed(this, WATCH_MS)
        }
    }

    /** Once per song: the server makes a stream from the start, which takes seconds deep into a song. */
    private fun warmStream() {
        if (warmedTurn == turn) return
        warmedTurn = turn
        exo.currentMediaItem?.let { media.warm(it.mediaId) }
    }

    private fun leaveSlowOriginal() {
        val now = SystemClock.elapsedRealtime()
        val allHere = exo.duration != C.TIME_UNSET && exo.bufferedPosition >= exo.duration - 500
        val held = exo.bufferedPosition - exo.currentPosition
        if (allHere || held > SHORT_BUFFER_MS) shortSince = null
        else if (now - (shortSince ?: now.also { shortSince = it }) >= SLOW_ORIGINAL_MS) warmStream()
        if (allHere || held > LOW_BUFFER_MS) { lowSince = null; return }
        val since = lowSince ?: now.also { lowSince = it }
        if (!network.metered) {
            if (now - since < SLOW_ORIGINAL_MS) return // it has only just begun, or jumped
            slowOriginalAt = now
            network.noteSlow()
        }
        lowSince = null
        val track = current ?: return
        val index = exo.currentMediaItemIndex
        val position = exo.currentPosition
        BuildHooks.log("left-original", "position" to position, "metered" to network.metered)
        swapping = true
        exo.replaceMediaItem(index, NorsonaMedia.item(track, settings.quality))
        exo.seekTo(index, position)
        swapping = false
        chooseNeighbours.run()
    }

    /** Tries again after an error that is now solved. */
    fun retry() {
        if (exo.playbackState == Player.STATE_IDLE && exo.mediaItemCount > 0) exo.prepare()
    }

    fun stop() {
        setSleepTimer(null, 0)
        cast.playback?.stop()
        exo.stop()
        exo.clearMediaItems()
    }

    // --- Sleep timer: here, since Android barely runs a hidden page's timers ---

    var sleepEndsAt: Long? = null
        private set
    private var sleepTick: Runnable? = null

    fun setSleepTimer(endsAt: Long?, fadeMs: Long) {
        sleepTick?.let(main::removeCallbacks)
        sleepTick = null
        sleepEndsAt = endsAt
        exo.volume = volume
        if (endsAt == null) return
        val tick = object : Runnable {
            override fun run() {
                val left = endsAt - System.currentTimeMillis()
                if (left <= 0) {
                    pause()
                    setSleepTimer(null, 0)
                    listener?.onSleepTimerEnded()
                    return
                }
                if (left < fadeMs) exo.volume = volume * left / fadeMs
                main.postDelayed(this, if (left > fadeMs) min(left - fadeMs, SLEEP_CHECK_MS) else FADE_STEP_MS)
            }
        }
        sleepTick = tick
        tick.run()
    }

    fun setQueue(tracks: List<Track>, startIndex: Int = 0, positionMs: Long = 0, quality: String = "auto") {
        settings = settings.copy(quality = quality)
        reopenedAt = null
        exo.setMediaItems(tracks.map(::itemFor), startIndex, positionMs)
        exo.prepare()
    }

    fun play() {
        cast.playback?.let { it.play(true); return }
        if (exo.playbackState == Player.STATE_IDLE) exo.prepare()
        exo.play()
    }

    fun pause() = cast.playback?.play(false) ?: exo.pause()
    fun seekTo(positionMs: Long) = cast.playback?.seek(positionMs) ?: exo.seekTo(positionMs)
    fun next() = exo.seekToNextMediaItem()
    fun previous() = exo.seekToPreviousMediaItem()
    fun release() {
        cast.release()
        network.close()
        main.removeCallbacksAndMessages(null)
        exo.release()
    }

    /**
     * The server drops a stream after 30 minutes without a request. Opening the
     * song again makes a new one, from the same position. Once per position, so
     * a track that is really gone doesn't loop.
     */
    private fun reopenIfStreamWasDropped(error: PlaybackException): Boolean {
        if (error.httpStatus() != 404) return false
        val here = exo.currentMediaItem?.mediaId to exo.currentPosition
        if (here == reopenedAt) return false
        reopenedAt = here
        exo.prepare()
        return true
    }

    private fun gainOf(mediaId: String): Float =
        LoudnessGain.linear(settings.gainDb(media.factsOf(mediaId)?.loudness))

    private companion object {
        const val REPORT_MS = 5_000L
        const val SLEEP_CHECK_MS = 60_000L
        const val FADE_STEP_MS = 250L
        const val BUFFER_MS = 5 * 60_000
        /** A whole CD-quality song, so leaving home doesn't interrupt it. */
        const val BUFFER_BYTES = 32 * 1024 * 1024
        const val WATCH_MS = 1_000L
        const val LOW_BUFFER_MS = 5_000L
        /** Good Wi-Fi holds more than this within a second or two. */
        const val SHORT_BUFFER_MS = 20_000L
        const val SLOW_ORIGINAL_MS = 2_500L
        const val UNKNOWN_LOSSLESS_BPS = 5_000_000
        const val UNKNOWN_LOSSY_BPS = 320_000
        const val START_BUFFER_MS = 500
        const val RESUME_BUFFER_MS = 2_000
    }
}
