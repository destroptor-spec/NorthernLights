package app.aurora.player

import android.content.Context
import android.os.Handler
import android.os.Looper
import android.os.SystemClock
import android.util.Log
import android.webkit.WebView
import androidx.annotation.OptIn
import androidx.media3.common.C
import androidx.media3.common.Format
import androidx.media3.common.MediaItem
import androidx.media3.common.PlaybackException
import androidx.media3.common.Player
import androidx.media3.common.util.UnstableApi
import androidx.media3.exoplayer.DecoderReuseEvaluation
import androidx.media3.exoplayer.analytics.AnalyticsListener
import androidx.media3.exoplayer.audio.AudioOutput
import androidx.media3.exoplayer.audio.AudioOutputProvider
import androidx.media3.exoplayer.audio.AudioSink
import androidx.media3.exoplayer.audio.AudioTrackAudioOutputProvider
import androidx.media3.exoplayer.audio.DefaultAudioSink
import androidx.media3.exoplayer.audio.ForwardingAudioOutput
import androidx.media3.exoplayer.audio.ForwardingAudioOutputProvider
import androidx.media3.exoplayer.source.MediaLoadData
import org.json.JSONObject
import java.io.BufferedOutputStream
import java.io.File
import java.io.OutputStream
import java.nio.ByteBuffer

/** What the test harness (android/harness) sees: one JSON line per event in the log, and the exact samples sent to the speaker. */
@OptIn(UnstableApi::class)
object BuildHooks {
    private const val TAG = "AuroraHarness"
    private val main = Handler(Looper.getMainLooper())

    fun log(event: String, vararg fields: Pair<String, Any?>) {
        val line = JSONObject().put("event", event).put("ms", SystemClock.elapsedRealtime())
        fields.forEach { (name, value) -> line.put(name, value ?: JSONObject.NULL) }
        Log.i(TAG, line.toString())
    }

    fun audioSink(context: Context): AudioSink =
        DefaultAudioSink.Builder(context).setEnableFloatOutput(true)
            .setAudioOutputProvider(object : ForwardingAudioOutputProvider(AudioTrackAudioOutputProvider.Builder(context).build()) {
                override fun getAudioOutput(config: AudioOutputProvider.OutputConfig): AudioOutput {
                    Recorder.opened(config.sampleRate, Integer.bitCount(config.channelMask), config.encoding)
                    return Recorded(super.getAudioOutput(config))
                }
            })
            .build()

    /** Android's own output, with a copy of what it accepts. */
    private class Recorded(output: AudioOutput) : ForwardingAudioOutput(output) {
        override fun write(buffer: ByteBuffer, encodedAccessUnitCount: Int, presentationTimeUs: Long): Boolean {
            val given = buffer.duplicate()
            val done = super.write(buffer, encodedAccessUnitCount, presentationTimeUs)
            given.limit(buffer.position())
            Recorder.wrote(given)
            return done
        }
    }

    /** The harness reads and taps the web screens over adb, as Chrome's own developer tools do. */
    fun attach(web: WebView) = WebView.setWebContentsDebuggingEnabled(true)

    fun attach(context: Context, player: AuroraPlayer) {
        Recorder.file = File(context.getExternalFilesDir(null), "sound.pcm")
        val exo = player.exo
        exo.addListener(object : Player.Listener {
            override fun onPlaybackStateChanged(state: Int) = log(
                "state", "state" to listOf("", "idle", "buffering", "ready", "ended")[state], "position" to exo.currentPosition, "index" to exo.currentMediaItemIndex,
            )
            override fun onIsPlayingChanged(isPlaying: Boolean) = log("playing", "playing" to isPlaying, "position" to exo.currentPosition)
            override fun onPlayWhenReadyChanged(playWhenReady: Boolean, reason: Int) = log("wanted", "play" to playWhenReady, "reason" to reason)
            override fun onMediaItemTransition(item: MediaItem?, reason: Int) =
                log("track", "title" to item?.mediaMetadata?.title, "index" to exo.currentMediaItemIndex, "reason" to reason)
            override fun onPlayerError(error: PlaybackException) =
                log("error", "code" to error.errorCodeName, "http" to error.httpStatus(), "cause" to error.cause?.javaClass?.simpleName, "position" to exo.currentPosition)
        })
        exo.addAnalyticsListener(object : AnalyticsListener {
            override fun onAudioInputFormatChanged(time: AnalyticsListener.EventTime, format: Format, reuse: DecoderReuseEvaluation?) =
                log("format", "mime" to format.sampleMimeType, "rate" to format.sampleRate, "encoding" to format.pcmEncoding)
            override fun onDownstreamFormatChanged(time: AnalyticsListener.EventTime, data: MediaLoadData) =
                log("quality", "kbps" to data.trackFormat?.averageBitrate?.let { it / 1000 }, "position" to exo.currentPosition, "index" to time.windowIndex)
            override fun onAudioUnderrun(time: AnalyticsListener.EventTime, bufferSize: Int, bufferSizeMs: Long, elapsedMs: Long) =
                log("underrun", "elapsed" to elapsedMs)
            override fun onAudioPositionAdvancing(time: AnalyticsListener.EventTime, playoutStartSystemTimeMs: Long) = log("audible")
            override fun onBandwidthEstimate(time: AnalyticsListener.EventTime, loadMs: Int, bytes: Long, estimate: Long) =
                log("bandwidth", "loadMs" to loadMs, "bytes" to bytes, "kbps" to estimate / 1000)
        })
        main.post(object : Runnable {
            override fun run() {
                if (PlaybackService.current !== player && PlaybackService.current != null) return
                if (exo.playbackState != Player.STATE_IDLE) {
                    log(
                        "tick", "position" to exo.currentPosition, "buffered" to exo.totalBufferedDuration, "index" to exo.currentMediaItemIndex,
                        "playing" to exo.isPlaying, "weak" to player.network.weak, "duration" to exo.duration.takeIf { it != C.TIME_UNSET },
                    )
                }
                main.postDelayed(this, 1_000)
            }
        })
        log("service")
    }

    /** Writes the samples after decoding, trimming and loudness: what the listener hears. */
    object Recorder {
        lateinit var file: File
        private var out: OutputStream? = null
        private var bytes = 0L
        private var format = Triple(0, 0, 0)

        @Synchronized fun start() {
            stop()
            out = BufferedOutputStream(file.outputStream(), 1 shl 16)
            bytes = 0
            log("record", "at" to 0, "rate" to format.first, "channels" to format.second, "encoding" to format.third)
        }

        @Synchronized fun stop() {
            out?.close()
            if (out != null) log("recorded", "bytes" to bytes)
            out = null
        }

        @Synchronized fun opened(sampleRateHz: Int, channelCount: Int, encoding: Int) {
            format = Triple(sampleRateHz, channelCount, encoding)
            if (out != null) log("record", "at" to bytes, "rate" to sampleRateHz, "channels" to channelCount, "encoding" to encoding)
        }

        @Synchronized fun wrote(buffer: ByteBuffer) {
            val target = out ?: return
            if (bytes > 200_000_000) return // a forgotten recording must not fill the phone
            val copy = ByteArray(buffer.remaining())
            buffer.get(copy)
            target.write(copy)
            bytes += copy.size
        }
    }
}
