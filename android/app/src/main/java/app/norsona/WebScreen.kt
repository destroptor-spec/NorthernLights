package app.norsona

import android.annotation.SuppressLint
import android.app.Activity
import android.content.ActivityNotFoundException
import android.content.Intent
import android.net.Uri
import android.os.Build
import android.os.Message
import android.view.ViewGroup
import android.webkit.RenderProcessGoneDetail
import android.webkit.ValueCallback
import android.webkit.WebChromeClient
import android.webkit.WebResourceError
import android.webkit.WebResourceRequest
import android.webkit.WebResourceResponse
import android.webkit.WebSettings
import android.webkit.WebView
import android.webkit.WebViewClient
import androidx.webkit.WebViewCompat

/** Norsona's web screens from one server. Every other address opens in the phone's browser. */
@SuppressLint("SetJavaScriptEnabled")
class WebScreen(
    private val activity: Activity,
    private val server: String,
    bridge: WebBridge,
    private val onUnreachable: () -> Unit,
    private val onCrash: () -> Unit,
) {
    val view = WebView(activity)
    var crashed = false
        private set
    var lastPage: String? = null
        private set
    private var files: ValueCallback<Array<Uri>>? = null

    init {
        BuildHooks.attach(view)
        view.setBackgroundColor(0) // no white before the page paints
        view.overScrollMode = WebView.OVER_SCROLL_NEVER
        view.settings.apply {
            javaScriptEnabled = true
            domStorageEnabled = true
            mediaPlaybackRequiresUserGesture = false // silent video backgrounds
            mixedContentMode = WebSettings.MIXED_CONTENT_NEVER_ALLOW
            allowFileAccess = false
            allowContentAccess = false
            setSupportMultipleWindows(true)
            userAgentString += " NorsonaAndroid/${BuildConfig.VERSION_NAME} (${Build.MODEL})"
        }
        // The page keeps its process while music plays with the screen off.
        view.setRendererPriorityPolicy(WebView.RENDERER_PRIORITY_IMPORTANT, false)
        WebViewCompat.addWebMessageListener(view, "NorsonaAndroid", setOf(server), bridge)
        view.webViewClient = Client()
        view.webChromeClient = Chrome()
    }

    fun open(page: String?) = view.loadUrl(page?.takeIf { isOurs(Uri.parse(it)) } ?: "$server/")

    /** Calls [then] once the page answers and what it shows now is on the screen. */
    fun whenDrawn(then: () -> Unit) {
        view.evaluateJavascript("0") {
            var called = false
            val once = { if (!called) { called = true; then() } }
            view.postVisualStateCallback(0, object : WebView.VisualStateCallback() {
                override fun onComplete(requestId: Long) = once()
            })
            view.postDelayed(once, DRAWN_AT_LATEST_MS) // it answers, so never keep it covered
        }
    }

    fun close() {
        files?.onReceiveValue(null)
        (view.parent as? ViewGroup)?.removeView(view)
        view.destroy()
    }

    private fun isOurs(address: Uri) = "${address.scheme}://${address.encodedAuthority}" == server

    private fun openOutside(address: Uri) {
        if (address.scheme !in setOf("https", "http", "mailto")) return
        try {
            activity.startActivity(Intent(Intent.ACTION_VIEW, address).addCategory(Intent.CATEGORY_BROWSABLE))
        } catch (_: ActivityNotFoundException) { }
    }

    private inner class Client : WebViewClient() {
        override fun shouldOverrideUrlLoading(view: WebView, request: WebResourceRequest): Boolean {
            if (!request.isForMainFrame || isOurs(request.url)) return false
            openOutside(request.url)
            return true
        }

        override fun doUpdateVisitedHistory(view: WebView, url: String, isReload: Boolean) {
            if (isOurs(Uri.parse(url))) lastPage = url
        }

        // Without a connection the web app's own offline copy usually answers, and this isn't called.
        override fun onReceivedError(view: WebView, request: WebResourceRequest, error: WebResourceError) {
            if (request.isForMainFrame) onUnreachable()
        }

        override fun onReceivedHttpError(view: WebView, request: WebResourceRequest, response: WebResourceResponse) {
            if (request.isForMainFrame && response.statusCode >= 500) onUnreachable()
        }

        override fun onRenderProcessGone(view: WebView, detail: RenderProcessGoneDetail): Boolean {
            crashed = true
            onCrash()
            return true // the music plays on; without this Android would end the whole app
        }
    }

    private inner class Chrome : WebChromeClient() {
        /** A page that wants a new window gets the phone's browser. */
        override fun onCreateWindow(view: WebView, isDialog: Boolean, isUserGesture: Boolean, result: Message): Boolean {
            val window = WebView(activity)
            window.webViewClient = object : WebViewClient() {
                override fun shouldOverrideUrlLoading(view: WebView, request: WebResourceRequest): Boolean {
                    if (request.url.scheme == "about") return false
                    openOutside(request.url)
                    view.post(view::destroy)
                    return true
                }
            }
            (result.obj as WebView.WebViewTransport).webView = window
            result.sendToTarget()
            return true
        }

        override fun onShowFileChooser(view: WebView, chosen: ValueCallback<Array<Uri>>, params: FileChooserParams): Boolean {
            files?.onReceiveValue(null)
            files = chosen
            return try {
                @Suppress("DEPRECATION")
                activity.startActivityForResult(params.createIntent(), 0)
                true
            } catch (_: ActivityNotFoundException) {
                files = null
                false
            }
        }
    }

    fun onFilesChosen(resultCode: Int, data: Intent?) {
        files?.onReceiveValue(WebChromeClient.FileChooserParams.parseResult(resultCode, data))
        files = null
    }

    private companion object {
        const val DRAWN_AT_LATEST_MS = 1_000L
    }
}
