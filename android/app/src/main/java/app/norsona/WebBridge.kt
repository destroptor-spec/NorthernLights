package app.norsona

import android.net.Uri
import android.os.Build
import android.os.Handler
import android.os.Looper
import android.webkit.WebView
import androidx.webkit.JavaScriptReplyProxy
import androidx.webkit.WebMessageCompat
import androidx.webkit.WebViewCompat
import org.json.JSONArray
import org.json.JSONObject
import java.util.concurrent.Semaphore
import java.util.concurrent.TimeUnit
import kotlin.concurrent.thread

/**
 * The line between Norsona's web screens and the player. Android offers it only
 * to pages of the paired server (`addWebMessageListener`), and it carries
 * commands and state, never the app key or a token. The other end, with every
 * message, is src/utils/nativeBridge.ts. Main thread only.
 */
class WebBridge(private val credentials: Credentials, private val screen: Screen) : WebViewCompat.WebMessageListener, NorsonaPlayer.Listener {
    /** What the page asks of the app around it. */
    interface Screen {
        fun onFirstScreen()
        fun onTheme(dark: Boolean)
        fun onBackResult(handled: Boolean)
        fun chooseOutput()
        fun chooseCast()
        fun changeServer()
    }

    private val main = Handler(Looper.getMainLooper())
    private var page: JavaScriptReplyProxy? = null
    private var player: NorsonaPlayer? = null
    private val early = ArrayDeque<JSONObject>() // said before the player was there
    private var castClientId = ""
    private var seq = 0
    private var entries: Map<String, Track> = emptyMap()
    private var approved: Semaphore? = null
    private var insets: JSONObject? = null
    private var output: JSONObject? = null

    fun attach(player: NorsonaPlayer) {
        this.player = player
        player.listener = this
        player.cast.send = ::send
        entries = player.queue.associateBy { it.entryId }
        while (early.isNotEmpty()) handle(early.removeFirst())
    }

    fun detach() {
        player?.cast?.send = null
        player?.listener = null
        player = null
        page = null
        approved = null
    }

    /** The page is gone (closed, reloaded or crashed); the music isn't. */
    fun forgetPage() {
        page = null
    }

    override fun onPostMessage(view: WebView, message: WebMessageCompat, sourceOrigin: Uri, isMainFrame: Boolean, reply: JavaScriptReplyProxy) {
        if (!isMainFrame) return
        page = reply
        val command = JSONObject(message.data ?: return)
        if (player == null) early.addLast(command) else handle(command)
    }

    private fun handle(command: JSONObject) {
        val player = player ?: return
        seq = command.optInt("seq", seq)
        when (command.getString("type")) {
            "hello" -> {
                castClientId = command.optString("clientId")
                welcome(player)
                if (credentials.appKeyId != null) player.cast.configure(castClientId)
            }
            "chooseCast" -> screen.chooseCast()
            "castTo" -> player.cast.castTo(command.getString("id"))
            "castStart" -> {
                val tracks = command.getJSONArray("entries").objects().map(Track::of)
                player.cast.accept(command.getString("sessionId"), tracks, command.getInt("index"),
                    command.getLong("positionMs"), command.getBoolean("playing"))
                entries = player.queue.associateBy { it.entryId }
            }
            "castEnd" -> player.cast.leave(command.getString("sessionId"), command.getBoolean("resume"), command.getBoolean("stopReceiver"))
            "castFollow" -> player.cast.playback?.follow(command.getInt("requestId"), command.getString("sessionId"),
                command.getString("outputId"), command.getInt("generation"))
            "castStatus" -> if (command.optString("sessionId") == player.cast.playback?.sessionId) {
                player.cast.playback?.message(command.getJSONObject("status"))
            }
            "ready" -> screen.onFirstScreen()
            "account" -> useAccount(command.getString("userId"))
            "pairingApproved" -> approved?.release()
            "signOut" -> { player.cast.reset(); player.stop(); credentials.clearKey() }
            "play" -> player.play(order(command), command.getInt("index"), command.getLong("positionMs"))
            "queue" -> player.edit(order(command))
            "resume" -> player.play()
            "pause" -> player.pause()
            "stop" -> player.stop()
            "seek" -> player.seekTo(command.getLong("positionMs"))
            "volume" -> {
                val level = command.getDouble("level")
                val remote = player.cast.playback
                if (remote != null) remote.volume(level) else player.volume = level.toFloat()
            }
            "settings" -> {
                val settings = command.getJSONObject("settings")
                player.settings = PlayerSettings.of(settings)
                player.cast.verbose = settings.optBoolean("castDebugLogging")
            }
            "sleepTimer" -> player.setSleepTimer(if (command.isNull("endsAt")) null else command.getLong("endsAt"), command.getLong("fadeMs"))
            "theme" -> screen.onTheme(command.getBoolean("dark"))
            "chooseOutput" -> screen.chooseOutput()
            "changeServer" -> screen.changeServer()
            "backResult" -> screen.onBackResult(command.getBoolean("handled"))
        }
        if (command.has("seq")) sendState() // also when nothing changed: the page waits for its number
    }

    /** The whole queue by entry ID, with only the entries that are new to the player. */
    private fun order(command: JSONObject): List<Track> {
        val fresh = command.getJSONArray("entries").objects().map(Track::of)
        val known = entries + fresh.associateBy { it.entryId }
        val order = command.getJSONArray("order").let { ids -> (0 until ids.length()).mapNotNull { known[ids.getString(it)] } }
        // An edit the player can't make now still leaves its entries known for the next one.
        entries = order.associateBy { it.entryId } + player!!.queue.associateBy { it.entryId }
        return order
    }

    private fun welcome(player: NorsonaPlayer) {
        seq = 0 // the page counts from the start again
        val queue = player.queue
        send(
            JSONObject().put("type", "welcome")
                .put("appKeyId", credentials.appKeyId ?: JSONObject.NULL)
                .put("order", JSONArray(queue.map { it.entryId }))
                .put("entries", JSONArray(queue.map { it.toPage() }))
                .put("state", state(player))
                .put("sleepEndsAt", player.sleepEndsAt ?: JSONObject.NULL),
        )
        insets?.let(::send)
        output?.let(::send)
    }

    // --- The player's news ---

    override fun onChange() = sendState()
    override fun onSleepTimerEnded() = send(JSONObject().put("type", "sleepTimerEnded"))

    override fun onError(track: Track?, httpStatus: Int?) {
        if (httpStatus == 401) {
            // The app's key was removed on the server. The page is still signed in, so ask for a new one.
            val account = credentials.account
            credentials.clearKey()
            if (account != null) { useAccount(account); return }
        }
        send(JSONObject().put("type", "error").put("title", track?.title ?: "this track"))
    }

    private fun sendState() {
        val player = player ?: return
        send(JSONObject().put("type", "state").put("state", state(player)))
    }

    private fun state(player: NorsonaPlayer) = JSONObject()
        .put("seq", seq)
        .put("entryId", player.cast.playback?.entryId ?: player.current?.entryId ?: JSONObject.NULL)
        .put("turn", player.turn)
        .put("skipped", player.skipped)
        .put("positionMs", player.positionMs)
        .put("at", System.currentTimeMillis())
        .put("durationMs", player.durationMs)
        .put("phase", player.phase)
        .put("buffering", player.buffering)

    // --- The app's news ---

    fun back(): Boolean {
        if (page == null) return false
        send(JSONObject().put("type", "back"))
        return true
    }

    fun setInsets(top: Float, right: Float, bottom: Float, left: Float) {
        insets = JSONObject().put("type", "insets").put("top", top).put("right", right).put("bottom", bottom).put("left", left).also(::send)
    }

    fun setOutput(name: String, kind: String) {
        output = JSONObject().put("type", "output").put("name", name).put("kind", kind).also(::send)
    }

    private fun send(event: JSONObject) {
        // A page that has just gone away can't be written to.
        runCatching { page?.postMessage(event.toString()) }.onFailure { page = null }
    }

    // --- The player's own sign-in ---

    /**
     * The player needs a key of its own, which outlives the page. The app asks
     * the server for one; the page, where the listener is signed in, approves
     * the code. The key itself never passes through the page.
     */
    private fun useAccount(userId: String) {
        if (credentials.appKey != null && credentials.account == userId) return
        if (approved != null) return // already asking
        if (credentials.account != userId) { player?.cast?.reset(); player?.stop() } // someone else's music
        credentials.clearKey()
        val server = credentials.server ?: return
        val approval = Semaphore(0).also { approved = it }
        thread(name = "pairing") {
            val key = runCatching {
                NorsonaApi(server) { null }.pair(
                    "Norsona on ${Build.MODEL}",
                    onCode = { code, _ -> main.post { if (approved === approval) send(JSONObject().put("type", "pairing").put("code", code)) } },
                    wait = { approval.tryAcquire(it, TimeUnit.MILLISECONDS) },
                )
            }
            main.post {
                if (approved !== approval) return@post // the app closed or the account changed meanwhile
                approved = null
                key.onSuccess {
                    credentials.saveKey(it.key, it.id, userId)
                    BuildHooks.log("paired")
                    send(JSONObject().put("type", "paired").put("appKeyId", it.id))
                    player?.cast?.configure(castClientId)
                    player?.retry()
                }.onFailure { main.postDelayed({ if (page != null) useAccount(userId) }, PAIR_AGAIN_MS) }
            }
        }
    }

    private companion object {
        const val PAIR_AGAIN_MS = 10_000L
    }
}

fun JSONArray.objects(): List<JSONObject> = (0 until length()).map(::getJSONObject)
