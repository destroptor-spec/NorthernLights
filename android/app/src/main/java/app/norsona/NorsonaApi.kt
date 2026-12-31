package app.norsona

import android.util.Base64
import org.json.JSONObject
import org.json.JSONArray
import java.io.IOException
import java.net.HttpURLConnection
import java.net.URL
import java.net.URLEncoder
import java.security.MessageDigest
import java.security.SecureRandom

class ApiException(val status: Int, val code: String, message: String) : IOException(message)

/** One entry of the queue. `page` is what the web screens know about the track, given back to them untouched. */
data class Track(
    val id: String,
    val title: String,
    val artist: String,
    val album: String,
    val entryId: String = id,
    val artHash: String? = null,
    val format: String? = null,
    val lossless: Boolean = false,
    val bitrateBps: Int? = null,
    val page: JSONObject? = null,
) {
    fun toPage(): JSONObject = JSONObject()
        .put("entryId", entryId).put("id", id).put("title", title).put("artist", artist).put("album", album)
        .put("artHash", artHash).put("format", format).put("lossless", lossless).put("bitrate", bitrateBps).put("track", page ?: JSONObject())

    companion object {
        fun of(json: JSONObject) = Track(
            id = json.getString("id"), title = json.getString("title"), artist = json.getString("artist"), album = json.getString("album"),
            entryId = json.getString("entryId"),
            artHash = json.optString("artHash").ifEmpty { null },
            format = json.optString("format").ifEmpty { null },
            lossless = json.optBoolean("lossless"),
            bitrateBps = json.optInt("bitrate").takeIf { it > 0 },
            page = json.optJSONObject("track"),
        )
    }
}

data class Loudness(val lufs: Double, val truePeakDbfs: Double?, val albumLufs: Double? = null)

class AppKey(val id: String, val key: String)

/** What the server says about playing one track. `url` carries a token: never log or store it. */
data class Playable(val url: String, val mimeType: String, val token: String, val durationSeconds: Double, val loudness: Loudness?)

/** Norsona's `/api/v1`, only what the player needs. Every call blocks: never call it from the main thread. */
class NorsonaApi(private val server: String, private val appKey: () -> String?) {

    fun playable(trackId: String, quality: String, direct: Boolean): Playable {
        val answer = call(
            "POST", "/api/v1/tracks/${encode(trackId)}/playback",
            JSONObject()
                .put("quality", if (direct) "source" else quality)
                .put("capabilities", JSONObject().put("hls", !direct).put("directPlay", direct)),
        )
        val source = answer.getJSONArray("sources").getJSONObject(0)
        val loudness = answer.getJSONObject("loudness")
        val url = server + source.getString("url")
        return Playable(
            url = url,
            mimeType = source.getString("mimeType"),
            token = Regex("[?&]token=([^&]+)").find(url)!!.groupValues[1],
            durationSeconds = answer.getJSONObject("track").optDouble("durationSeconds", 0.0),
            loudness = if (loudness.isNull("trackLufs")) null else Loudness(
                loudness.getDouble("trackLufs"),
                if (loudness.isNull("truePeakDbfs")) null else loudness.getDouble("truePeakDbfs"),
                if (loudness.isNull("albumLufs")) null else loudness.getDouble("albumLufs"),
            ),
        )
    }

    fun receiverAppId(): String = callRaw("GET", "/api/client-config").getString("castReceiverAppId").trim()

    fun castMediaToken(): String =
        call("POST", "/api/v1/auth/scoped-token", JSONObject().put("scope", "media").put("expiresIn", "12h")).getString("token")

    fun artworkLinks(tracks: List<Track>): Map<String, String> {
        val ids = tracks.mapNotNull { it.artHash }.distinct()
        if (ids.isEmpty()) return emptyMap()
        val links = call("POST", "/api/v1/artwork/links", JSONObject().put("ids", JSONArray(ids))).getJSONObject("links")
        return ids.associateWith { links.getString(it) }
    }

    /** Refresh the existing grant only. Another controller may already have replaced it. */
    fun receiverGrant(sessionId: String, outputId: String, generation: Int): JSONObject =
        call("POST", "/api/v1/playback-sessions/${encode(sessionId)}/output/refresh",
            JSONObject().put("outputId", outputId).put("generation", generation))

    fun mediaToken(): String =
        call("POST", "/api/v1/auth/scoped-token", JSONObject().put("scope", "media").put("expiresIn", "15m")).getString("token")

    /** True when a Norsona server answers at this address. */
    fun answers(): Boolean = callRaw("GET", "/api/live").optString("status") == "ok"

    /**
     * Asks the server for a code, hands it to [onCode], then asks for the key
     * until the listener has approved the code. [wait] may return early, once
     * the approval is known.
     */
    fun pair(deviceName: String, onCode: (code: String, address: String) -> Unit, wait: (ms: Long) -> Unit = { Thread.sleep(it) }): AppKey {
        val verifier = ByteArray(32).also(SecureRandom()::nextBytes).toBase64Url()
        val challenge = MessageDigest.getInstance("SHA-256").digest(verifier.toByteArray()).toBase64Url()
        val request = call(
            "POST", "/api/v1/pairing/requests",
            JSONObject().put("clientName", deviceName).put("platform", "android").put("verifierChallenge", challenge),
        )
        onCode(request.getString("userCode"), request.getString("verificationUri"))
        val exchange = JSONObject()
            .put("requestId", request.getString("requestId"))
            .put("requestSecret", request.getString("requestSecret"))
            .put("verifier", verifier)
        while (true) {
            wait(request.getLong("intervalSeconds") * 1000)
            val answer = call("POST", "/api/v1/pairing/exchange", exchange) // throws once expired or refused
            if (answer.getString("status") == "authorized") return AppKey(answer.getJSONObject("client").getString("id"), answer.getString("key"))
        }
    }

    private fun call(method: String, path: String, body: JSONObject? = null) = callRaw(method, path, body).getJSONObject("data")

    private fun callRaw(method: String, path: String, body: JSONObject? = null): JSONObject {
        val connection = URL(server + path).openConnection() as HttpURLConnection
        try {
            connection.requestMethod = method
            connection.connectTimeout = 8_000
            connection.readTimeout = 15_000
            connection.setRequestProperty("Accept", "application/json")
            appKey()?.let { connection.setRequestProperty("Authorization", "Bearer $it") }
            if (body != null) {
                connection.doOutput = true
                connection.setRequestProperty("Content-Type", "application/json")
                connection.outputStream.use { it.write(body.toString().toByteArray()) }
            }
            val status = connection.responseCode
            if (status !in 200..299) {
                val error = runCatching {
                    JSONObject(connection.errorStream.bufferedReader().readText()).getJSONObject("error")
                }.getOrNull()
                throw ApiException(status, error?.optString("code") ?: "HTTP_$status", error?.optString("message") ?: "The server answered $status.")
            }
            return JSONObject(connection.inputStream.bufferedReader().readText())
        } finally {
            connection.disconnect()
        }
    }

    private fun ByteArray.toBase64Url() = Base64.encodeToString(this, Base64.URL_SAFE or Base64.NO_PADDING or Base64.NO_WRAP)

    private fun encode(value: String) = URLEncoder.encode(value, "UTF-8").replace("+", "%20")
}
