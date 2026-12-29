package app.aurora.player

import android.content.Context
import android.os.Handler
import android.os.Looper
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
 * Aurora's player: a list of upcoming tracks and the few things that can be
 * done to it. It knows nothing about screens, so the web screens, Kotlin
 * screens or Android Auto can all drive it. Main thread only.
 */
@OptIn(UnstableApi::class)
class AuroraPlayer(context: Context, private val credentials: Credentials) {
    interface Listener {
        /** The track, the position or whether it plays changed; also every few seconds while it plays. */
        fun onChange()
        /** The player gave up on this track. */
        fun onError(track: Track?, httpStatus: Int?)
        fun onSleepTimerEnded()
    }

    var listener: Listener? = null
    private val main = Handler(Looper.getMainLooper())
    private val media = AuroraMedia(credentials)

    /** Tracks, covers: anything `aurora://`. */
    val dataSource = ResolvingDataSource.Factory(DefaultHttpDataSource.Factory(), media)

    val network = NetworkState(context)

    private val meter = DefaultBandwidthMeter.Builder(context).setInitialBitrateSupplier { kind -> network.firstGuessBps(kind) }.build().apply {
        addEventListener(main) { _, _, speedBps ->
            network.remember(NetworkTypeObserver.getInstance(context).networkType, speedBps)
        }
    }

    val exo: ExoPlayer = ExoPlayer.Builder(context)
        .setLooper(Looper.getMainLooper())
        .setRenderersFactory(AuroraRenderersFactory(context, { BuildHooks.audioSink(context) }, media::factsOf, ::gainOf))
        .setBandwidthMeter(meter)
        .setTrackSelector(
            DefaultTrackSelector(context, AuroraTrackSelection.Factory(network)).apply {
                // Aurora's playlists don't state rate or channels. Without this Auto could never change quality.
                parameters = buildUponParameters()
                    .setAllowAudioMixedSampleRateAdaptiveness(true)
                    .setAllowAudioMixedChannelCountAdaptiveness(true)
                    .build()
            },
        )
        .setMediaSourceFactory(
            DefaultMediaSourceFactory(context)
                .setDataSourceFactory(dataSource)
                .setLoadErrorHandlingPolicy(AuroraLoadErrors(media)),
        )
        .setLoadControl(
            // Music is small: hold minutes, to ride through tunnels and lifts.
            DefaultLoadControl.Builder()
                .setBufferDurationsMs(BUFFER_MS, BUFFER_MS, START_BUFFER_MS, RESUME_BUFFER_MS)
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
            if (value.quality != old.quality) useQuality()
        }

    val queue: List<Track> get() = (0 until exo.mediaItemCount).mapNotNull { exo.getMediaItemAt(it).track }
    val current: Track? get() = exo.currentMediaItem?.track

    /** Counts up each time a track starts, so one starting over shows too. */
    var turn = 0
        private set

    /** The last track was left with Next in the notification or on a headset. */
    var skipped = false
        private set
    private var commanded = false
    private var lastIndex = 0

    val buffering: Boolean get() = exo.playWhenReady && exo.playbackState == Player.STATE_BUFFERING
    val durationMs: Long get() = exo.duration.takeIf { it != C.TIME_UNSET } ?: 0

    /** In the web screens' words. A call or another app's sound pauses, also when Android ends that pause itself. */
    val phase: String get() = when {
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
            if (exo.isPlaying) listener?.onChange()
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
                turn++
                skipped = reason == Player.MEDIA_ITEM_TRANSITION_REASON_SEEK && !commanded && exo.currentMediaItemIndex > lastIndex
            }

            override fun onEvents(player: Player, events: Player.Events) {
                lastIndex = exo.currentMediaItemIndex
                listener?.onChange()
            }
        })
        main.postDelayed(report, REPORT_MS)
    }

    /** Plays `order[index]`. What is already loaded is used, so the next track starts at once. */
    fun play(order: List<Track>, index: Int, positionMs: Long) {
        if (index !in order.indices) return
        reopenedAt = null
        commanded = true
        if (edit(order)) exo.seekTo(index, positionMs)
        else exo.setMediaItems(order.map { AuroraMedia.item(it, settings.quality) }, index, positionMs)
        exo.prepare()
        exo.play()
        commanded = false
    }

    /** The queue changed around the track that plays, which plays on. False when that track isn't in it. */
    fun edit(order: List<Track>): Boolean {
        val edits = QueueEdit.between(queue.map { it.entryId }, order.map { it.entryId }, exo.currentMediaItemIndex) ?: return false
        for (edit in edits) {
            exo.replaceMediaItems(edit.from, edit.to, order.subList(edit.newFrom, edit.newTo).map { AuroraMedia.item(it, settings.quality) })
        }
        return true
    }

    /** From the next track on; the one that plays keeps its sound. */
    private fun useQuality() {
        val playing = exo.currentMediaItemIndex
        val items = queue.map { AuroraMedia.item(it, settings.quality) }
        if (playing + 1 < items.size) exo.replaceMediaItems(playing + 1, items.size, items.subList(playing + 1, items.size))
        if (playing in 1..items.size) exo.replaceMediaItems(0, playing, items.subList(0, playing))
    }

    /** Tries again after an error that is now solved. */
    fun retry() {
        if (exo.playbackState == Player.STATE_IDLE && exo.mediaItemCount > 0) exo.prepare()
    }

    fun stop() {
        setSleepTimer(null, 0)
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
                    exo.pause()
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
        exo.setMediaItems(tracks.map { AuroraMedia.item(it, quality) }, startIndex, positionMs)
        exo.prepare()
    }

    fun play() {
        if (exo.playbackState == Player.STATE_IDLE) exo.prepare()
        exo.play()
    }

    fun pause() = exo.pause()
    fun seekTo(positionMs: Long) = exo.seekTo(positionMs)
    fun next() = exo.seekToNextMediaItem()
    fun previous() = exo.seekToPreviousMediaItem()
    fun release() {
        main.removeCallbacks(report)
        sleepTick?.let(main::removeCallbacks)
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
        const val START_BUFFER_MS = 500
        const val RESUME_BUFFER_MS = 2_000
    }
}
