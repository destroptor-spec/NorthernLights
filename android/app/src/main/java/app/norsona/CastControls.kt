package app.norsona

import android.os.Handler
import android.os.Looper
import androidx.annotation.OptIn
import androidx.media3.common.C
import androidx.media3.common.DeviceInfo
import androidx.media3.common.Player
import androidx.media3.common.SimpleBasePlayer
import androidx.media3.common.util.UnstableApi
import com.google.common.util.concurrent.Futures
import com.google.common.util.concurrent.ListenableFuture
import com.google.common.util.concurrent.SettableFuture
import kotlin.math.roundToInt

/** What plays on another device, and what can be asked of it. */
interface RemotePlayback {
    val order: List<Track>
    val entryId: String?
    val phase: String
    val playing: Boolean
    val buffering: Boolean
    val position: Long
    val duration: Long
    val level: Double
    val repeatsAll: Boolean
    fun play(value: Boolean)
    fun seek(time: Long)
    fun skip(by: Int)
    fun volume(level: Double)
}

/**
 * The Cast device as Android sees a player, so the app's own media session keeps
 * its notification, lock screen and volume keys, and Android keeps the app awake.
 * Holds the current song and its neighbours only: enough for Next and Previous.
 */
@OptIn(UnstableApi::class)
class CastControls(private val remote: RemotePlayback) : SimpleBasePlayer(Looper.getMainLooper()) {
    private val main = Handler(Looper.getMainLooper())
    private var skip: SettableFuture<Void?>? = null
    private var skippedFrom: String? = null

    fun changed() {
        if (remote.entryId != skippedFrom) skip?.set(null)
        invalidateState()
    }

    private fun songs(): List<Track> {
        val current = remote.order.find { it.entryId == remote.entryId } ?: return emptyList()
        val next = CastQueue.neighbour(remote.order, current.entryId, 1, remote.repeatsAll)
        val previous = CastQueue.neighbour(remote.order, current.entryId, -1, remote.repeatsAll)
        // Each once: a queue of two that repeats has the same song on both sides.
        return listOfNotNull(previous.takeIf { it != next }, current, next).distinctBy { it.entryId }
    }

    private fun currentIndex(songs: List<Track>) = songs.indexOfFirst { it.entryId == remote.entryId }

    override fun getState(): State {
        val songs = songs()
        val state = State.Builder().setAvailableCommands(COMMANDS).setDeviceInfo(DEVICE)
            .setDeviceVolume((remote.level * VOLUME_STEPS).roundToInt().coerceIn(0, VOLUME_STEPS))
        if (songs.isEmpty()) return state.build()
        val running = remote.playing && !remote.buffering
        return state
            .setPlaylist(songs.map { track ->
                val length = if (track.entryId == remote.entryId && remote.duration > 0) remote.duration * 1000 else C.TIME_UNSET
                MediaItemData.Builder(track.entryId).setMediaItem(NorsonaMedia.item(track, "auto")).setDurationUs(length).setIsSeekable(true).build()
            })
            .setCurrentMediaItemIndex(currentIndex(songs))
            .setPlayWhenReady(remote.playing, Player.PLAY_WHEN_READY_CHANGE_REASON_REMOTE)
            .setPlaybackState(
                when {
                    remote.phase == "ended" -> Player.STATE_ENDED
                    remote.buffering -> Player.STATE_BUFFERING
                    else -> Player.STATE_READY
                },
            )
            .setContentPositionMs(if (running) PositionSupplier.getExtrapolating(remote.position, 1f) else PositionSupplier.getConstant(remote.position))
            .build()
    }

    override fun handleSetPlayWhenReady(playWhenReady: Boolean): ListenableFuture<*> = done { remote.play(playWhenReady) }

    override fun handleSeek(mediaItemIndex: Int, positionMs: Long, seekCommand: Int): ListenableFuture<*> {
        val by = mediaItemIndex - currentIndex(songs())
        if (by == 0 || mediaItemIndex == C.INDEX_UNSET) return done { remote.seek(if (positionMs == C.TIME_UNSET) 0 else positionMs) }
        // The new song shows at once, and stays unless the device hasn't changed over in time.
        skip?.set(null)
        val answer = SettableFuture.create<Void?>()
        skip = answer
        skippedFrom = remote.entryId
        main.postDelayed({ answer.set(null) }, SKIP_MS)
        remote.skip(if (by > 0) 1 else -1)
        return answer
    }

    override fun handleSetDeviceVolume(deviceVolume: Int, flags: Int) = done { remote.volume(deviceVolume.toDouble() / VOLUME_STEPS) }
    override fun handleIncreaseDeviceVolume(flags: Int) = done { remote.volume(remote.level + 1.0 / VOLUME_STEPS) }
    override fun handleDecreaseDeviceVolume(flags: Int) = done { remote.volume(remote.level - 1.0 / VOLUME_STEPS) }
    override fun handleSetDeviceMuted(muted: Boolean, flags: Int) = done { if (muted) remote.volume(0.0) }

    private fun done(action: () -> Unit): ListenableFuture<*> {
        action()
        return Futures.immediateVoidFuture()
    }

    private companion object {
        const val VOLUME_STEPS = 20
        const val SKIP_MS = 4_000L
        val DEVICE: DeviceInfo = DeviceInfo.Builder(DeviceInfo.PLAYBACK_TYPE_REMOTE).setMaxVolume(VOLUME_STEPS).build()
        val COMMANDS: Player.Commands = Player.Commands.Builder().addAll(
            Player.COMMAND_PLAY_PAUSE, Player.COMMAND_SEEK_IN_CURRENT_MEDIA_ITEM, Player.COMMAND_SEEK_TO_DEFAULT_POSITION,
            Player.COMMAND_SEEK_TO_NEXT, Player.COMMAND_SEEK_TO_NEXT_MEDIA_ITEM,
            Player.COMMAND_SEEK_TO_PREVIOUS, Player.COMMAND_SEEK_TO_PREVIOUS_MEDIA_ITEM,
            Player.COMMAND_GET_CURRENT_MEDIA_ITEM, Player.COMMAND_GET_TIMELINE, Player.COMMAND_GET_METADATA,
            Player.COMMAND_GET_DEVICE_VOLUME, Player.COMMAND_SET_DEVICE_VOLUME_WITH_FLAGS, Player.COMMAND_ADJUST_DEVICE_VOLUME_WITH_FLAGS,
        ).build()
    }
}
