package app.norsona

import android.app.Activity
import android.content.Context
import android.os.Handler
import android.os.Looper
import android.view.ContextThemeWrapper
import androidx.mediarouter.app.MediaRouteChooserDialog
import androidx.mediarouter.media.MediaRouteSelector
import androidx.mediarouter.media.MediaRouter
import com.google.android.gms.cast.CastMediaControlIntent
import com.google.android.gms.cast.framework.CastContext
import com.google.android.gms.cast.framework.CastOptions
import com.google.android.gms.cast.framework.CastSession
import com.google.android.gms.cast.framework.CastState
import com.google.android.gms.cast.framework.CastStateListener
import com.google.android.gms.cast.framework.OptionsProvider
import com.google.android.gms.cast.framework.SessionManagerListener
import com.google.android.gms.cast.framework.SessionProvider
import org.json.JSONArray
import org.json.JSONObject
import java.util.concurrent.Executors

class CastConfiguration : OptionsProvider {
    override fun getCastOptions(context: Context): CastOptions = CastOptions.Builder()
        .setReceiverApplicationId(receiverId)
        .setStopReceiverApplicationWhenEndingSession(true)
        .setResumeSavedSession(true)
        .build()

    override fun getAdditionalSessionProviders(context: Context): List<SessionProvider>? = null

    companion object {
        // CastContext is process-wide. Set before lazy initialization and update it on a server change.
        @Volatile var receiverId = ""
    }
}

/** Lives with the player, independent of the Activity and of any one web page. */
class NativeCast(
    context: Context,
    private val credentials: Credentials,
    private val player: NorsonaPlayer,
) : SessionManagerListener<CastSession> {
    private val app = context.applicationContext
    private val main = Handler(Looper.getMainLooper())
    private val io = Executors.newSingleThreadExecutor()
    private var configVersion = 0
    private var sdk: CastContext? = null
    private var session: CastSession? = null
    private var clientId = ""
    private var custom = false
    private var connecting = false
    private var suspended = false
    private var returnHere = false
    private var joining = false
    private var pendingOwner = ""
    private var restoring = false
    private var restoreEntry = ""
    private val discovery = CastStateListener { publish() }
    private val router by lazy { MediaRouter.getInstance(app) }
    private var lookingFor: MediaRouteSelector? = null
    private val routes = object : MediaRouter.Callback() {
        override fun onRouteAdded(router: MediaRouter, route: MediaRouter.RouteInfo) = sendDevices()
        override fun onRouteChanged(router: MediaRouter, route: MediaRouter.RouteInfo) = sendDevices()
        override fun onRouteRemoved(router: MediaRouter, route: MediaRouter.RouteInfo) = sendDevices()
    }
    private var sentDevices = ""

    /** The app is on screen: speakers and TVs are looked for, and the Connect menu offers what is there. */
    var visible = false
        set(value) {
            field = value
            look()
        }
    var send: ((JSONObject) -> Unit)? = null
    var playback: CastPlayback? = null
        private set
    var verbose = false
        set(value) {
            if (field == value) return
            field = value
            if (playback != null) requestStatus()
        }

    // The existing receiver answers its diagnostics setting with an immediate status.
    fun requestStatus() {
        val target = session ?: return
        if (!custom || !target.isConnected) return
        val request = JSONObject().put("type", "aurora.diagnostics").put("enabled", verbose)
        runCatching { target.sendMessage(CHANNEL, request.toString()) }
    }

    fun configure(id: String) {
        val server = credentials.server ?: return
        if (credentials.appKeyId == null || id.isBlank() || !CastQueue.reachableOrigin(server)) return
        if (sdk != null && id == clientId) {
            sentDevices = "" // a page that was reloaded knows nothing
            sendDevices()
            publish()
            playback?.reportVolume()
            return
        }
        if (sdk != null) reset()
        val version = ++configVersion
        clientId = id
        setUp(server, version, RETRY_MS)
    }

    /** The server may be away when the app opens. Asked again until it answers, ever less often. */
    private fun setUp(server: String, version: Int, retryIn: Long) {
        io.execute {
            val configured = runCatching { NorsonaApi(server) { null }.receiverAppId() }.getOrNull()
            main.post {
                if (version != configVersion || server != credentials.server) return@post
                if (configured == null) {
                    main.postDelayed({
                        if (version == configVersion) setUp(server, version, (retryIn * 2).coerceAtMost(RETRY_MAX_MS))
                    }, retryIn)
                    return@post
                }
                start(configured.ifEmpty { CastMediaControlIntent.DEFAULT_MEDIA_RECEIVER_APPLICATION_ID }, version)
            }
        }
    }

    private fun start(receiver: String, version: Int) {
        custom = receiver != CastMediaControlIntent.DEFAULT_MEDIA_RECEIVER_APPLICATION_ID
        CastConfiguration.receiverId = receiver
        runCatching {
            CastContext.getSharedInstance(app, io).addOnSuccessListener { context ->
                if (version != configVersion) return@addOnSuccessListener
                runCatching {
                    context.setReceiverApplicationId(receiver)
                    context.sessionManager.addSessionManagerListener(this, CastSession::class.java)
                    context.addCastStateListener(discovery)
                    sdk = context
                    look()
                    context.sessionManager.currentCastSession?.takeIf { it.isConnected }?.let {
                        if (session !== it) onSessionResumed(it, false)
                    }
                    publish()
                }.onFailure { reset() }
            }
        }
    }

    /**
     * Asks Android for Cast devices while the app is on screen. The SDK does so
     * itself only when the app next comes to the front after the SDK started,
     * and here it starts with the app already open.
     */
    private fun look() {
        val wanted = sdk?.takeIf { visible }?.mergedSelector
        if (wanted == lookingFor) return
        if (lookingFor != null) router.removeCallback(routes)
        lookingFor = wanted
        if (wanted == null) return
        router.addCallback(wanted, routes, MediaRouter.CALLBACK_FLAG_REQUEST_DISCOVERY)
        sendDevices()
    }

    private fun devices() = lookingFor?.let { wanted ->
        router.routes.filter { !it.isDefault && !it.isBluetooth && it.isEnabled && it.matchesSelector(wanted) }
    }.orEmpty()

    /** The speakers and TVs the Connect menu lists, told only when they change: Android also reports every volume step. */
    private fun sendDevices() {
        val list = JSONArray(devices().map {
            JSONObject().put("id", it.id).put("name", it.name).put("kind", when (it.deviceType) {
                MediaRouter.RouteInfo.DEVICE_TYPE_TV -> "tv"
                MediaRouter.RouteInfo.DEVICE_TYPE_GROUP -> "group"
                else -> "speaker"
            })
        })
        if (list.toString() == sentDevices) return
        sentDevices = list.toString()
        send?.invoke(JSONObject().put("type", "castDevices").put("devices", list))
        publish()
    }

    /** Casts to a device the page listed. The SDK starts the session when its route is chosen, as Android's own list does it. */
    fun castTo(id: String) {
        if (sdk == null || session != null || connecting) return
        val route = devices().find { it.id == id }
        if (route == null) error() else runCatching { route.select() }.onFailure { error() }
    }

    private fun deviceKnown(): Boolean {
        val context = sdk ?: return false
        if (context.castState != CastState.NO_DEVICES_AVAILABLE) return true
        return lookingFor?.let { router.isRouteAvailable(it, MediaRouter.AVAILABILITY_FLAG_IGNORE_DEFAULT_ROUTE) } == true
    }

    fun choose(activity: Activity, dark: Boolean) {
        val context = sdk ?: return
        if (session != null || connecting || activity.isFinishing) return
        runCatching {
            // The dialog reads AppCompat's colours, which the app's own theme doesn't have.
            val theme = if (dark) androidx.appcompat.R.style.Theme_AppCompat else androidx.appcompat.R.style.Theme_AppCompat_Light
            MediaRouteChooserDialog(ContextThemeWrapper(activity, theme)).apply {
                routeSelector = requireNotNull(context.mergedSelector)
                show()
            }
        }.onFailure { error() }
    }

    fun publish() {
        val state = when {
            playback != null -> "CONNECTED"
            connecting || joining -> "CONNECTING"
            !deviceKnown() -> "NO_DEVICES_AVAILABLE"
            else -> "NOT_CONNECTED"
        }
        send?.invoke(JSONObject().put("type", "castState").put("state", state)
            .put("mediaEnded", playback?.phase == "ended")
            .put("name", session?.castDevice?.friendlyName.orEmpty()).put("sessionId", session?.sessionId.orEmpty())
            .put("canFollow", playback?.canFollow == true).put("following", playback?.following == true))
    }

    private fun error() { send?.invoke(JSONObject().put("type", "castError")) }

    private fun bind(next: CastSession) {
        session = next
        suspended = false
        connecting = false
        if (!custom) return
        runCatching {
            next.setMessageReceivedCallbacks(CHANNEL) { _, _, raw ->
                if (session === next) {
                    val message = runCatching { JSONObject(raw) }.getOrNull() ?: return@setMessageReceivedCallbacks
                    if (joining && message.optString("type") == "aurora.status") {
                        pendingOwner = message.optString("castingClientId").takeUnless { it == "null" }.orEmpty()
                        if (restoring) {
                            restoreEntry = message.optString("queueEntryId").takeUnless { it == "null" }.orEmpty()
                            if (pendingOwner == clientId && restoreEntry.isNotBlank()) requestQueue(next, restoreEntry)
                        }
                    }
                    playback?.message(message)
                }
            }
            requestStatus()
        }
    }

    private fun requestQueue(target: CastSession, restoreEntry: String = "") {
        if (session !== target || !joining) return
        send?.invoke(JSONObject().put("type", "castJoin").put("sessionId", target.sessionId)
            .put("name", target.castDevice?.friendlyName.orEmpty()).put("owner", pendingOwner)
            .put("restoreEntry", restoreEntry))
    }

    override fun onSessionStarting(session: CastSession) { connecting = true; publish() }
    override fun onSessionStarted(session: CastSession, sessionId: String) {
        restoring = false
        joining = true
        pendingOwner = ""
        bind(session)
        publish()
        // Let the receiver identify a cast owned by another of this listener's devices.
        main.postDelayed({ requestQueue(session) }, 1500)
        main.postDelayed({ if (this.session === session && joining) leave(false, false) }, 15_000)
    }

    fun accept(id: String, order: List<Track>, index: Int, position: Long, playing: Boolean) {
        val target = session ?: return
        if (!joining || target.sessionId != id || suspended) return
        val media = target.remoteMediaClient
        if (media == null) { error(); leave(false, false); return }
        if (restoring && (pendingOwner != clientId || restoreEntry.isBlank() ||
                order.getOrNull(index)?.entryId != restoreEntry || player.exo.playWhenReady)) {
            leave(false, false)
            return
        }
        val fresh = !restoring && pendingOwner.isEmpty() && !media.hasMediaSession()
        if (!fresh && index !in order.indices) { leave(false, false); return }
        joining = false
        val remote = CastPlayback(target, credentials, clientId, custom, player, io, ::publish,
            send = { send?.invoke(it) },
            takenOver = { leave(false, false) },
            onFailure = { stop -> error(); leave(false, stop) })
        playback = remote
        player.exo.pause()
        player.exo.clearMediaItems()
        publish()
        if (fresh && target.volume > 0.3) remote.volume(0.3)
        if (restoring) remote.adopt(order, index)
        else if (index in order.indices) remote.load(order, index, position, playing)
        else player.listener?.onChange()
        player.onControls?.invoke(remote.controls)
        restoring = false
    }

    override fun onSessionResuming(session: CastSession, sessionId: String) { connecting = true; publish() }
    override fun onSessionResumed(session: CastSession, wasSuspended: Boolean) {
        // Never bootstrap from a stale queue when the SDK restores a session.
        val current = playback
        if (current == null && custom) {
            // Process recreation. Wait for this receiver to name our client and an entry we still have.
            joining = true
            restoring = true
            pendingOwner = ""
            bind(session)
            publish()
            main.postDelayed({ if (this.session === session && joining) leave(false, false) }, 15_000)
            return
        }
        if (current == null || current.sessionId != session.sessionId) {
            sdk?.sessionManager?.endCurrentSession(false)
            finish()
            return
        }
        bind(session)
        current.rebind(session)
        publish()
    }

    override fun onSessionSuspended(session: CastSession, reason: Int) {
        if (session !== this.session) return
        suspended = true
        playback?.unbind()
        publish()
    }

    override fun onSessionEnding(session: CastSession) = Unit
    override fun onSessionEnded(session: CastSession, error: Int) {
        if (this.session === session) finish()
    }
    override fun onSessionResumeFailed(session: CastSession, error: Int) { finish() }
    override fun onSessionStartFailed(session: CastSession, error: Int) { finish(); error() }

    /** Only an explicit Stop casting transfers playing audio back here. */
    fun leave(id: String, resume: Boolean, stopReceiver: Boolean) {
        if (id.isNotBlank() && session?.sessionId == id) leave(resume, stopReceiver)
    }

    private fun leave(resume: Boolean, stopReceiver: Boolean) {
        if (session == null) return
        joining = false
        returnHere = resume && !suspended
        playback?.unbind()
        sdk?.sessionManager?.endCurrentSession(stopReceiver && !suspended)
    }

    private fun finish(discard: Boolean = false) {
        val previous = playback
        previous?.unbind()
        if (previous != null) send?.invoke(JSONObject().put("type", "castVolume").put("level", player.volume))
        runCatching { session?.removeMessageReceivedCallbacks(CHANNEL) }
        session = null
        playback = null
        joining = false
        restoring = false
        connecting = false
        suspended = false
        val resume = returnHere
        returnHere = false
        publish()
        if (!discard && previous != null) {
            val index = previous.order.indexOfFirst { it.entryId == previous.entryId }
            if (index >= 0) {
                player.setQueue(previous.order, index, previous.position, player.settings.quality)
                if (resume && previous.playing) player.play()
            }
            player.listener?.onChange()
        }
        if (previous != null) player.onControls?.invoke(player.exo)
    }

    fun reset(stop: Boolean = true) {
        configVersion++
        clientId = ""
        sdk?.removeCastStateListener(discovery)
        sdk?.sessionManager?.removeSessionManagerListener(this, CastSession::class.java)
        if (stop && session != null) sdk?.sessionManager?.endCurrentSession(playback != null && !suspended)
        sdk = null
        look()
        finish(discard = true)
    }

    fun release() {
        send = null
        reset(stop = false)
        main.removeCallbacksAndMessages(null)
        io.shutdownNow()
    }

    companion object {
        const val CHANNEL = "urn:x-cast:aurora.status"
        private const val RETRY_MS = 5_000L
        private const val RETRY_MAX_MS = 5 * 60_000L
    }
}
