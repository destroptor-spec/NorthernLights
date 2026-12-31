package app.norsona

import android.os.Handler
import android.os.Looper
import android.os.SystemClock
import com.google.android.gms.cast.Cast
import com.google.android.gms.cast.MediaQueueItem
import com.google.android.gms.cast.MediaSeekOptions
import com.google.android.gms.cast.MediaStatus
import com.google.android.gms.cast.framework.CastSession
import com.google.android.gms.cast.framework.media.RemoteMediaClient
import org.json.JSONArray
import org.json.JSONObject
import java.util.concurrent.Executor

/** One accepted Cast session. All changes to playback state happen on the main thread. */
class CastPlayback(
    private var session: CastSession,
    credentials: Credentials,
    private val clientId: String,
    private val custom: Boolean,
    private val player: NorsonaPlayer,
    private val io: Executor,
    private val publish: () -> Unit,
    private val send: (JSONObject) -> Unit,
    private val takenOver: () -> Unit,
    private val onFailure: (stopReceiver: Boolean) -> Unit,
) : RemotePlayback {
    val sessionId = session.sessionId
    private val server = requireNotNull(credentials.server)
    private val key = credentials.appKey
    private val api = NorsonaApi(server) { key }
    private val main = Handler(Looper.getMainLooper())
    private var client: RemoteMediaClient? = null
    private var version = 0
    private var token: String? = null
    private var window = emptyList<String>()
    private var editing = false
    private var awaiting: String? = null
    private var confirmed = !custom
    private var loaded = false
    private var restoringWindow = false
    private var lastStatus = 0L
    private var idleSince = 0L
    private var pendingFollow = 0
    private var repeat = player.settings.repeat
    private var ended = false
    /** The receiver gave up on the current song. Play loads it again. */
    private var broken = false
    /** Something has sounded in this session, so a later failure is about a song and not the device. */
    private var played = false
    private var skipping = false
    private val clock = PlayClock(SystemClock::elapsedRealtime)
    override var order: List<Track> = emptyList()
        private set
    override var entryId: String? = null
        private set
    override var playing = false
        private set
    override var duration = 0L
        private set
    /** Counted on between the receiver's reports, which are up to five seconds apart. */
    override val position: Long get() = clock.read(duration)
    override var buffering = false
        private set
    var canFollow = false
        private set
    var following = false
        private set
    override var level = 0.0
        private set
    override val repeatsAll get() = repeat == "all"
    override val phase get() = when {
        entryId == null -> "idle"
        ended -> "ended"
        playing -> "playing"
        else -> "paused"
    }

    /** Android's notification, lock screen and volume keys. */
    val controls = CastControls(this)

    private fun changed() {
        player.listener?.onChange()
        controls.changed()
    }

    private fun mark(at: Long = position) = clock.set(at, running = playing && !buffering && !ended && client != null)

    private fun failed() = onFailure(loaded && confirmed)

    /** One song that fails must not end the session, unless nothing has played yet: then it is likely the device. */
    private fun songFailed() {
        if (!played) { failed(); return }
        awaiting = null
        broken = true
        val at = position
        playing = false
        buffering = false
        mark(at)
        player.listener?.onError(order.find { it.entryId == entryId }, null)
        changed()
    }

    private val volumeListener = object : Cast.Listener() {
        override fun onVolumeChanged() {
            if (client == null) return
            val level = if (session.isMute) 0.0 else session.volume
            if (level !in 0.0..1.0) return
            this@CastPlayback.level = level
            send(JSONObject().put("type", "castVolume").put("level", level))
            controls.changed()
        }
    }
    private val callback = object : RemoteMediaClient.Callback() {
        override fun onStatusUpdated() {
            val remote = client ?: return
            val status = remote.mediaStatus ?: return
            if (status.playerState == MediaStatus.PLAYER_STATE_IDLE) {
                if (awaiting != null || !confirmed) return
                when (status.idleReason) {
                    MediaStatus.IDLE_REASON_FINISHED -> {
                        if (ended || following) return
                        end()
                    }
                    // A receiver that follows the session goes on by itself.
                    MediaStatus.IDLE_REASON_ERROR -> if (!broken && !ended && !following) songFailed()
                }
                return
            }
            // A previous LOAD's item IDs can still be visible while the next one is pending.
            if (awaiting != null && window.isEmpty()) return
            val id = status.mediaInfo?.customData?.optString("queueEntryId")?.takeIf { it.isNotBlank() && it != "null" }
                ?: CastQueue.inferEntry(window, remote.mediaQueue.itemIds, status.currentItemId, awaiting != null || following)
                ?: return
            update(id, remote.isPlaying, remote.isBuffering, remote.approximateStreamPosition, remote.streamDuration)
        }
        override fun onQueueStatusUpdated() = reconcile()
    }

    init { rebind(session) }

    private fun end() {
        val at = position
        ended = true
        playing = false
        buffering = false
        mark(at)
        publish()
        changed()
    }

    fun reportVolume() = volumeListener.onVolumeChanged()

    fun adopt(tracks: List<Track>, index: Int) {
        order = tracks
        entryId = tracks[index].entryId
        confirmed = true
        loaded = true
        played = true
        // The next status supplies position and transport state. Never issue a LOAD on restoration.
        callback.onStatusUpdated()
        client?.requestStatus()
        renew()
    }

    fun rebind(next: CastSession) {
        unbind()
        session = next
        client = next.remoteMediaClient
        client?.registerCallback(callback)
        session.addCastListener(volumeListener)
        volumeListener.onVolumeChanged()
        client?.requestStatus()
        if (awaiting != null && window.isEmpty()) {
            // A suspension cancelled preparation before the request went out.
            load(order, order.indexOfFirst { it.entryId == entryId }, position, playing)
        }
        if (token != null) main.postDelayed(::renew, 1000)
    }

    fun unbind() {
        version++
        pendingFollow = 0
        editing = false
        main.removeCallbacksAndMessages(null)
        runCatching { client?.unregisterCallback(callback) }
        runCatching { session.removeCastListener(volumeListener) }
        client = null
        mark() // what happens there from now on is unknown
    }

    fun message(data: JSONObject) {
        if (!custom || client == null) return
        when (data.optString("type")) {
            "aurora.session.follow.ack" -> {
                val request = data.optInt("requestId")
                if (request != 0 && request == pendingFollow) answer(request, data.optBoolean("ok"))
            }
            "aurora.status" -> {
                val ts = data.optLong("ts")
                if (ts <= lastStatus) return
                lastStatus = ts
                val owner = data.optString("castingClientId")
                if (owner != clientId) {
                    if (confirmed && !owner.isNullOrEmpty() && owner != "null") takenOver()
                    return
                }
                confirmed = true
                val caps = data.optJSONArray("caps")
                val capable = caps != null && (0 until caps.length()).any { caps.optString(it) == "session-follow" }
                val follows = data.optBoolean("following")
                // A heartbeat can describe the old grant while a new one is in flight.
                // Only an acknowledgement with the matching request ID accepts a handover.
                if (canFollow != capable || follows != following) {
                    canFollow = capable
                    following = follows
                    publish()
                }
                val state = data.optString("playerState")
                if (state == "IDLE" && data.isNull("queueEntryId") && loaded && awaiting == null && !ended && !broken) {
                    if (idleSince == 0L) {
                        idleSince = ts
                        main.postDelayed({
                            if (idleSince == ts) player.cast.requestStatus()
                        }, 2100)
                    } else if (ts - idleSince >= 2000) {
                        end()
                    }
                }
                if (state in listOf("PLAYING", "PAUSED", "BUFFERING")) {
                    update(data.optString("queueEntryId"), state == "PLAYING", state == "BUFFERING",
                        (1000 * data.optDouble("currentTime", 0.0)).toLong(), (1000 * data.optDouble("duration", 0.0)).toLong())
                }
            }
        }
    }

    private fun update(id: String, running: Boolean, waiting: Boolean, time: Long, length: Long) {
        if ((awaiting != null && id != awaiting) || (entryId != id && order.none { it.entryId == id })) return
        val moved = entryId != id
        idleSince = 0L
        val restarted = !moved && repeat == "one" && playing && duration > 0 && position >= duration - 6000 && time < 1000
        if (!waiting) awaiting = null
        if (moved || restarted) {
            entryId = id
            player.noteCastTransition(skipping)
            skipping = false
        }
        broken = false
        if (ended) { ended = false; publish() }
        buffering = waiting
        if (!waiting) playing = running
        if (playing && !waiting) played = true
        duration = length.coerceAtLeast(0)
        mark(time)
        changed()
        reconcile()
    }

    /** Fetch credentials and covers off the main thread. A superseded load cannot be sent. */
    private fun prepare(tracks: List<Track>, onFail: () -> Unit, done: (CastMedia, List<MediaQueueItem>) -> Unit) {
        val intent = version
        val cached = token
        val quality = player.settings.quality
        io.execute {
            val access = runCatching { cached ?: api.castMediaToken() }.getOrNull()
            val art = runCatching { api.artworkLinks(tracks) }.getOrDefault(emptyMap())
            main.post {
                if (intent != version || client == null) return@post
                if (access == null) { onFail(); return@post }
                if (token == null) main.postDelayed(::renew, 10 * 60 * 60_000L)
                token = access
                runCatching {
                    val media = CastMedia(server, access, clientId, custom)
                    done(media, media.items(tracks, quality, art))
                }.onFailure { onFail() }
            }
        }
    }

    private fun renew() {
        val current = session
        io.execute {
            val fresh = runCatching { api.castMediaToken() }.getOrNull()
            main.post {
                if (session !== current || client == null) return@post
                if (fresh != null) {
                    token = fresh
                    if (custom && !following) sendMessage(JSONObject().put("type", "aurora.media-token").put("token", fresh))
                }
                main.postDelayed(::renew, if (fresh == null) 60_000L else 10 * 60 * 60_000L)
            }
        }
    }

    fun load(tracks: List<Track>, index: Int, time: Long, autoplay: Boolean) {
        val selected = tracks.getOrNull(index) ?: return
        val intent = ++version
        restoringWindow = false
        order = tracks
        entryId = selected.entryId
        idleSince = 0L
        awaiting = entryId
        duration = 0
        playing = autoplay
        buffering = true
        broken = false
        skipping = false
        mark(time)
        if (ended) { ended = false; publish() }
        window = emptyList()
        editing = false
        changed()
        prepare(CastQueue.window(order, selected.entryId, repeat), ::songFailed) { media, items ->
            for (count in items.size downTo 1) {
                val request = media.load(items.take(count), position, playing, repeat)
                if (request.toJson().toString().toByteArray().size > CastQueue.MAX_BYTES) continue
                window = tracksFor(items.take(count))
                val pending = requireNotNull(client).load(request)
                loaded = true
                pending.setResultCallback { result ->
                    if (intent == version && awaiting != null && !result.status.isSuccess) songFailed()
                }
                main.postDelayed({ if (intent == version && awaiting != null) songFailed() }, 30_000)
                return@prepare
            }
            songFailed()
        }
    }

    private fun tracksFor(items: List<MediaQueueItem>) =
        items.map { requireNotNull(it.media?.customData?.getString("queueEntryId")) }

    fun edit(tracks: List<Track>) {
        if (!following && tracks.none { it.entryId == entryId }) return
        order = tracks
        if (!following && loaded && awaiting == null && window.isEmpty()) restoringWindow = true
        reconcile()
    }

    fun repeatMode(value: String) {
        if (repeat == value) return
        repeat = value
        if (!following) {
            client?.queueSetRepeatMode(CastMedia.repeatMode(value), null)
            reconcile()
        }
    }

    /** One mutation at a time. Never use a partial or stale item-ID list to remove the playing track. */
    private fun reconcile() {
        val remote = client ?: return
        if (following || editing || awaiting != null || ended || broken) return
        val status = remote.mediaStatus ?: return
        if (restoringWindow) {
            // After process death, trust only an exact match between the SDK queue and receiver metadata.
            val ids = remote.mediaQueue.itemIds
            val items = status.queueItems
            if (ids.isEmpty() || items.map { it.itemId } != ids.toList()) return
            val entries = items.map { it.media?.customData?.optString("queueEntryId").orEmpty() }
            if (entries.any { it.isBlank() || it == "null" }) return
            window = entries
            restoringWindow = false
        }
        if (window.isEmpty()) return
        val current = status.currentItemId
        val desired = CastQueue.window(order, entryId ?: return, repeat)
        val edit = CastQueue.edit(window, remote.mediaQueue.itemIds.toList(), current, desired) ?: return
        val intent = version
        if (edit.remove.isNotEmpty()) {
            val ids = remote.mediaQueue.itemIds
            editing = true
            remote.queueRemoveItems(edit.remove.toIntArray(), null).setResultCallback {
                if (version != intent) return@setResultCallback
                editing = false
                if (it.status.isSuccess) {
                    window = window.filterIndexed { index, _ -> ids[index] !in edit.remove }
                    reconcile()
                }
            }
        } else if (edit.append.isNotEmpty()) {
            editing = true
            prepare(edit.append, onFail = { editing = false }) { _, items -> // tried again at the next report
                if (following || remote.mediaStatus?.currentItemId != current ||
                    CastQueue.window(order, entryId ?: "", repeat) != desired) {
                    editing = false
                    reconcile()
                    return@prepare
                }
                val batch = items.toMutableList()
                while (batch.isNotEmpty() && JSONArray(batch.map { it.toJson() }).toString().toByteArray().size > CastQueue.MAX_BYTES) {
                    batch.removeAt(batch.lastIndex)
                }
                if (batch.isEmpty()) { editing = false; return@prepare }
                remote.queueInsertItems(batch.toTypedArray(), MediaQueueItem.INVALID_ITEM_ID, null).setResultCallback {
                    if (version != intent) return@setResultCallback
                    editing = false
                    if (it.status.isSuccess) {
                        window = window + tracksFor(batch)
                        reconcile()
                    }
                }
            }
        }
    }

    override fun play(value: Boolean) {
        val at = position
        playing = value
        mark(at)
        if ((ended || broken) && value) load(order, order.indexOfFirst { it.entryId == entryId }, 0, true)
        else if (loaded && (awaiting == null || window.isNotEmpty())) {
            if (value) client?.play() else client?.pause()
        }
        changed()
    }

    /** Next or Previous outside the page. The receiver moves in what it holds; else the song is loaded. */
    override fun skip(by: Int) {
        val remote = client ?: return
        val target = CastQueue.neighbour(order, entryId, by, repeatsAll)
        val at = window.indexOf(entryId)
        val held = target != null && at >= 0 && window.getOrNull(at + by) == target.entryId
        if (!ended && !broken && awaiting == null && (following || held)) {
            skipping = by > 0
            if (by > 0) remote.queueNext(null) else remote.queuePrev(null)
        } else if (target != null) {
            player.noteCastTransition(by > 0)
            load(order, order.indexOf(target), 0, true)
        }
    }

    override fun seek(time: Long) {
        mark(time)
        if (loaded && (awaiting == null || window.isNotEmpty())) client?.seek(MediaSeekOptions.Builder().setPosition(position).build())
        changed()
    }

    override fun volume(level: Double) {
        if (client == null) return
        this.level = level.coerceIn(0.0, 1.0)
        runCatching { session.volume = this.level }
        controls.changed()
    }

    fun stop() {
        version++
        editing = false
        order = emptyList()
        entryId = null
        awaiting = null
        loaded = false
        window = emptyList()
        playing = false
        buffering = false
        broken = false
        duration = 0
        mark(0)
        client?.stop()
        changed()
    }

    private fun sendMessage(data: JSONObject) {
        if (session.isConnected) runCatching { session.sendMessage(NativeCast.CHANNEL, data.toString()) }
    }

    /** The web page names the grant. Only the paired Kotlin client fetches its own copy of the credential. */
    fun follow(request: Int, id: String, output: String, generation: Int) {
        if (!canFollow || output != "receiver:$sessionId" || client == null) return
        pendingFollow = request
        main.postDelayed({ if (pendingFollow == request) answer(request, false) }, 14_000)
        val intent = version
        io.execute {
            val grant = runCatching { api.receiverGrant(id, output, generation) }.getOrNull()
            main.post {
                if (version != intent || pendingFollow != request || client == null) return@post
                if (grant == null || grant.optString("outputId") != output || grant.optInt("generation") != generation) {
                    answer(request, false)
                    return@post
                }
                sendMessage(grant.put("type", "aurora.session.follow").put("requestId", request)
                    .put("sessionId", id).put("castingClientId", clientId)
                    .put("quality", CastQueue.quality(player.settings.quality)).put("mediaToken", token))
            }
        }
    }

    private fun answer(request: Int, ok: Boolean) {
        pendingFollow = 0
        if (ok) { following = true; publish() }
        send(JSONObject().put("type", "castFollowAck").put("requestId", request).put("ok", ok))
    }
}
