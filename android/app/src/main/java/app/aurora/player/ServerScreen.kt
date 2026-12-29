package app.aurora.player

import android.app.Activity
import android.view.View
import android.view.inputmethod.EditorInfo
import android.view.inputmethod.InputMethodManager
import android.widget.Button
import android.widget.EditText
import android.widget.TextView
import androidx.webkit.WebViewFeature
import kotlin.concurrent.thread

/** Which Aurora server to open: the first start, a server that doesn't answer, and Change server. */
class ServerScreen(private val activity: Activity, private val onChosen: (address: String) -> Unit) {
    val view: View = activity.layoutInflater.inflate(R.layout.server, null).apply { visibility = View.GONE }
    private val address = view.findViewById<EditText>(R.id.address)
    private val problem = view.findViewById<TextView>(R.id.problem)
    private val connect = view.findViewById<Button>(R.id.connect)

    val isShown get() = view.visibility == View.VISIBLE
    var isProblem = false
        private set

    init {
        connect.setOnClickListener { check() }
        address.setOnEditorActionListener { _, action, _ -> (action == EditorInfo.IME_ACTION_GO).also { if (it) check() } }
    }

    fun show(current: String?, message: String?) {
        isProblem = message != null
        address.setText(current?.removePrefix("https://").orEmpty())
        connect.setText(if (isProblem) R.string.try_again else R.string.connect)
        tell(message)
        view.visibility = View.VISIBLE
    }

    fun hide() {
        activity.getSystemService(InputMethodManager::class.java).hideSoftInputFromWindow(view.windowToken, 0)
        view.visibility = View.GONE
    }

    private fun tell(message: String?) {
        problem.text = message
        problem.visibility = if (message == null) View.GONE else View.VISIBLE
        connect.isEnabled = true
    }

    private fun check() {
        val server = ServerAddress.of(address.text.toString(), allowHttp = BuildConfig.DEBUG)
        if (server == null) return tell(activity.getString(R.string.bad_address))
        if (!WebViewFeature.isFeatureSupported(WebViewFeature.WEB_MESSAGE_LISTENER)) return tell(activity.getString(R.string.old_webview))
        connect.isEnabled = false
        thread {
            val answers = runCatching { AuroraApi(server) { null }.answers() }.getOrDefault(false)
            activity.runOnUiThread { if (answers) { tell(null); onChosen(server) } else tell(activity.getString(R.string.no_answer, server.substringAfter("://"))) }
        }
    }
}

object ServerAddress {
    /** `music.example.com` → `https://music.example.com`; null when it can't be a server's address. */
    fun of(typed: String, allowHttp: Boolean): String? {
        val text = typed.trim()
        val scheme = if ("://" in text) text.substringBefore("://").lowercase() else "https"
        val host = text.substringAfter("://").substringBefore('/').substringBefore('?').lowercase()
        if (scheme != "https" && !(scheme == "http" && allowHttp)) return null
        if (!Regex("""([a-z0-9]([a-z0-9.-]*[a-z0-9])?|\[[0-9a-f:]+])(:\d{1,5})?""").matches(host)) return null
        // As the page's own origin says it, which leaves out the usual port.
        return "$scheme://${host.removeSuffix(if (scheme == "https") ":443" else ":80")}"
    }
}
