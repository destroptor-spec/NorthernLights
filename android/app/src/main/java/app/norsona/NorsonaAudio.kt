package app.norsona

import android.content.Context
import android.os.Handler
import androidx.annotation.OptIn
import androidx.media3.common.C
import androidx.media3.common.Format
import androidx.media3.common.MediaItem
import androidx.media3.common.MimeTypes
import androidx.media3.common.Timeline
import androidx.media3.common.util.UnstableApi
import androidx.media3.exoplayer.DefaultRenderersFactory
import androidx.media3.exoplayer.Renderer
import androidx.media3.exoplayer.audio.AudioRendererEventListener
import androidx.media3.exoplayer.audio.AudioSink
import androidx.media3.exoplayer.audio.ForwardingAudioSink
import androidx.media3.exoplayer.audio.MediaCodecAudioRenderer
import androidx.media3.exoplayer.mediacodec.MediaCodecAdapter
import androidx.media3.exoplayer.mediacodec.MediaCodecSelector
import androidx.media3.exoplayer.source.MediaSource.MediaPeriodId
import java.nio.ByteBuffer
import java.nio.ByteOrder
import kotlin.math.roundToLong

/** Silence that coding added before and after a track, to be cut away so albums play without gaps. */
object Gapless {
    private const val AAC_FRAME = 1024
    private const val MP3_DECODER_DELAY = 529
    private val DECODERS_THAT_DROP_THEIR_DELAY = setOf("c2.android.mp3.decoder", "OMX.google.mp3.decoder")

    data class Trim(val start: Int, val end: Int)

    /**
     * Norsona's HLS is AAC made by ffmpeg: one empty frame first, then the track
     * filled up to whole frames. MPEG-TS can't say so, but it can be worked out.
     */
    fun hls(durationSeconds: Double, sampleRate: Int, fromStart: Boolean): Trim {
        val samples = (durationSeconds * sampleRate).roundToLong()
        return Trim(if (fromStart) AAC_FRAME else 0, if (samples <= 0) 0 else Math.floorMod(-samples, AAC_FRAME.toLong()).toInt())
    }

    /**
     * Media3 cuts the MP3 decoder's own delay. Android's software decoder has
     * already cut it, so the start of every track would be lost and its end
     * would be silent.
     */
    fun mp3(start: Int, end: Int, decoder: String?): Trim =
        if (decoder in DECODERS_THAT_DROP_THEIR_DELAY && start >= MP3_DECODER_DELAY) Trim(start - MP3_DECODER_DELAY, end + MP3_DECODER_DELAY)
        else Trim(start, end)
}

/**
 * Loudness and trimming, both changed at the exact sample where one track ends
 * and the next begins. Setting the player's volume at the track change would be
 * early or late by whatever is already waiting to be played, and can't boost.
 */
@OptIn(UnstableApi::class)
class NorsonaAudioSink(sink: AudioSink, private val factsOf: (mediaId: String) -> Playable?) : ForwardingAudioSink(sink) {
    /** Asked for every buffer, so a changed loudness setting is heard at once. */
    var gainNow: () -> Float = { 1f }
    var decoder: String? = null
    var sourceMime: String? = null
    var fromStart = true

    private var configuredFor: MediaPeriodId? = null
    private var configured: Format? = null
    private var source: ByteBuffer? = null
    private var samples: ByteBuffer = ByteBuffer.allocateDirect(0)

    override fun configure(config: AudioSink.AudioSinkConfig) {
        val format = config.format
        val last = configured
        // Auto changed quality inside a song. The sound has the same shape, and
        // setting up again would cut the track's end silence out of its middle.
        if (last != null && config.mediaPeriodId != null && config.mediaPeriodId == configuredFor &&
            last.sampleRate == format.sampleRate && last.channelCount == format.channelCount && last.pcmEncoding == format.pcmEncoding
        ) return
        val trim = trimFor(config)
        super.configure(
            AudioSink.AudioSinkConfig.Builder(
                format.buildUpon().setEncoderDelay(trim.start).setEncoderPadding(trim.end)
                    .setPcmEncoding(if (Pcm.bytesPerSample(format.pcmEncoding) != null) C.ENCODING_PCM_FLOAT else format.pcmEncoding)
                    .build(),
            )
                .setPreferredBufferSizeOverride(config.preferredBufferSizeOverride)
                .setOutputChannelMapping(config.outputChannelMapping)
                .setTimeline(config.timeline)
                .setMediaPeriodId(config.mediaPeriodId)
                .build(),
        )
        configured = format
        configuredFor = config.mediaPeriodId
    }

    private fun trimFor(config: AudioSink.AudioSinkConfig): Gapless.Trim {
        val format = config.format
        val item = config.mediaPeriodId?.let { config.timeline.itemOf(it) }
        val facts = item?.let { factsOf(it.mediaId) }
        return when {
            facts != null && item.localConfiguration?.mimeType == MimeTypes.APPLICATION_M3U8 ->
                Gapless.hls(facts.durationSeconds, format.sampleRate, fromStart)
            sourceMime == MimeTypes.AUDIO_MPEG -> Gapless.mp3(format.encoderDelay, format.encoderPadding, decoder)
            else -> Gapless.Trim(format.encoderDelay, format.encoderPadding)
        }
    }

    override fun handleBuffer(buffer: ByteBuffer, presentationTimeUs: Long, encodedAccessUnitCount: Int): Boolean {
        // A buffer the sink hasn't finished comes back unchanged and must be handed over as the same object.
        if (source !== buffer) {
            val encoding = configured?.pcmEncoding ?: C.ENCODING_INVALID
            val width = Pcm.bytesPerSample(encoding) ?: return super.handleBuffer(buffer, presentationTimeUs, encodedAccessUnitCount)
            val needed = buffer.remaining() / width * 4
            if (samples.capacity() < needed) samples = ByteBuffer.allocateDirect(needed).order(ByteOrder.nativeOrder())
            samples.clear()
            Pcm.toFloat(buffer.duplicate().order(ByteOrder.nativeOrder()), encoding, gainNow(), samples)
            samples.flip()
            source = buffer
        }
        if (!super.handleBuffer(samples, presentationTimeUs, encodedAccessUnitCount)) return false
        buffer.position(buffer.limit())
        source = null
        return true
    }

    override fun flush() {
        source = null
        super.flush()
    }

    override fun reset() {
        source = null
        configured = null
        configuredFor = null
        super.reset()
    }
}

@OptIn(UnstableApi::class)
private fun Timeline.itemOf(id: MediaPeriodId): MediaItem? {
    val index = getIndexOfPeriod(id.periodUid)
    if (index == C.INDEX_UNSET) return null
    return getWindow(getPeriod(index, Timeline.Period()).windowIndex, Timeline.Window()).mediaItem
}

/** Tells the sink which track the sound now going out belongs to. */
@OptIn(UnstableApi::class)
private class NorsonaAudioRenderer(
    context: Context,
    selector: MediaCodecSelector,
    decoderFallback: Boolean,
    handler: Handler,
    listener: AudioRendererEventListener,
    private val sink: NorsonaAudioSink,
    private val gainOf: (mediaId: String) -> Float,
) : MediaCodecAudioRenderer(context, selector, decoderFallback, handler, listener, sink) {
    private class Stream(val mediaId: String?, val mime: String?, val fromStart: Boolean)

    private val upcoming = ArrayDeque<Stream>()

    override fun onStreamChanged(formats: Array<out Format>, startPositionUs: Long, offsetUs: Long, mediaPeriodId: MediaPeriodId) {
        upcoming.addLast(Stream(timeline.itemOf(mediaPeriodId)?.mediaId, formats.firstOrNull()?.sampleMimeType, startPositionUs - offsetUs < 20_000))
        super.onStreamChanged(formats, startPositionUs, offsetUs, mediaPeriodId)
    }

    override fun onProcessedStreamChange() {
        super.onProcessedStreamChange()
        upcoming.removeFirstOrNull()?.let(::use)
    }

    override fun onPositionReset(positionUs: Long, joining: Boolean, sampleStreamIsResetToKeyFrame: Boolean) {
        super.onPositionReset(positionUs, joining, sampleStreamIsResetToKeyFrame)
        // A seek drops what was still to come out, so the newest track is the one heard next.
        upcoming.lastOrNull()?.let(::use)
        upcoming.clear()
    }

    override fun onCodecInitialized(name: String, configuration: MediaCodecAdapter.Configuration, initializedTimestampMs: Long, initializationDurationMs: Long) {
        sink.decoder = name
        super.onCodecInitialized(name, configuration, initializedTimestampMs, initializationDurationMs)
    }

    override fun onDisabled() {
        upcoming.clear()
        super.onDisabled()
    }

    private fun use(stream: Stream) {
        sink.gainNow = { stream.mediaId?.let(gainOf) ?: 1f }
        sink.sourceMime = stream.mime
        sink.fromStart = stream.fromStart
    }
}

@OptIn(UnstableApi::class)
class NorsonaRenderersFactory(
    context: Context,
    private val buildSink: () -> AudioSink,
    private val factsOf: (mediaId: String) -> Playable?,
    private val gainOf: (mediaId: String) -> Float,
) : DefaultRenderersFactory(context) {
    override fun buildAudioRenderers(
        context: Context, extensionRendererMode: Int, mediaCodecSelector: MediaCodecSelector, enableDecoderFallback: Boolean,
        audioSink: AudioSink, eventHandler: Handler, eventListener: AudioRendererEventListener, out: ArrayList<Renderer>,
    ) {
        out.add(
            NorsonaAudioRenderer(
                context, mediaCodecSelector, enableDecoderFallback, eventHandler, eventListener, NorsonaAudioSink(buildSink(), factsOf), gainOf,
            ),
        )
    }
}
