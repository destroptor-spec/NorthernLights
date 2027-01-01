package app.norsona

import android.app.Activity
import android.content.ComponentName
import android.content.Intent
import android.content.pm.ActivityInfo
import android.content.res.Configuration
import android.os.Build
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.provider.Settings
import android.view.View
import android.view.ViewGroup.LayoutParams.MATCH_PARENT
import android.widget.FrameLayout
import android.window.OnBackInvokedDispatcher
import androidx.core.view.ViewCompat
import androidx.core.view.WindowCompat
import androidx.core.view.WindowInsetsCompat
import androidx.media3.session.MediaController
import androidx.media3.session.SessionToken
import androidx.mediarouter.app.SystemOutputSwitcherDialogController
import com.google.common.util.concurrent.ListenableFuture

/**
 * The app's one screen: Norsona's web screens from the chosen server, full
 * size. Kotlin adds what a web page can't: which server, Back, the screen's
 * edges, the output list and the player underneath.
 */
class MainActivity : Activity(), WebBridge.Screen {
    private val main = Handler(Looper.getMainLooper())
    private lateinit var credentials: Credentials
    private lateinit var bridge: WebBridge
    private lateinit var outputs: OutputName
    private lateinit var root: FrameLayout
    private lateinit var cover: View
    private lateinit var spinner: View
    private lateinit var server: ServerScreen
    private var web: WebScreen? = null
    private var dark = false
    private var onScreen = false
    private var controller: ListenableFuture<MediaController>? = null
    private val showAnyway = Runnable { showPage() }
    private val showCover = Runnable { cover() }
    private val showSpinner = Runnable { spinner.animate().alpha(1f).setDuration(150) }
    private val leaveAnyway = Runnable { moveTaskToBack(true) }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        WindowCompat.setDecorFitsSystemWindows(window, false)
        // As the installed web app: upright on phones. Tablets turn as they like.
        if (resources.configuration.smallestScreenWidthDp < 600) requestedOrientation = ActivityInfo.SCREEN_ORIENTATION_PORTRAIT
        credentials = Credentials(this)
        bridge = WebBridge(credentials, this)
        outputs = OutputName(this, bridge::setOutput)
        server = ServerScreen(this, ::useServer)
        cover = layoutInflater.inflate(R.layout.start, null)
        spinner = cover.findViewById(R.id.spinner)
        root = FrameLayout(this).apply {
            addView(cover, MATCH_PARENT, MATCH_PARENT)
            addView(server.view, MATCH_PARENT, MATCH_PARENT)
        }
        setContentView(root)
        onTheme(resources.configuration.uiMode and Configuration.UI_MODE_NIGHT_MASK == Configuration.UI_MODE_NIGHT_YES)
        ViewCompat.setOnApplyWindowInsetsListener(root) { _, insets -> useInsets(insets); WindowInsetsCompat.CONSUMED }
        if (Build.VERSION.SDK_INT >= 33) onBackInvokedDispatcher.registerOnBackInvokedCallback(OnBackInvokedDispatcher.PRIORITY_DEFAULT, ::back)

        // Connecting starts the player's service, and staying connected keeps the queue while the app is open.
        controller = MediaController.Builder(this, SessionToken(this, ComponentName(this, PlaybackService::class.java))).buildAsync().apply {
            addListener({ PlaybackService.current?.let { bridge.attach(it); it.cast.visible = onScreen } }, mainExecutorCompat())
        }

        if (credentials.server == null) server.show(null, null) else openWeb(savedInstanceState?.getString(PAGE))
    }

    override fun onStart() {
        super.onStart()
        onScreen = true
        PlaybackService.current?.cast?.visible = true
        outputs.start()
        if (web?.crashed == true) openWeb(web?.lastPage) else waitForPage()
    }

    override fun onStop() {
        onScreen = false
        main.removeCallbacks(showCover)
        PlaybackService.current?.cast?.visible = false
        outputs.stop()
        super.onStop()
    }

    override fun onSaveInstanceState(out: Bundle) {
        super.onSaveInstanceState(out)
        out.putString(PAGE, web?.lastPage)
    }

    override fun onDestroy() {
        main.removeCallbacksAndMessages(null)
        bridge.detach()
        controller?.let(MediaController::releaseFuture)
        web?.close()
        super.onDestroy()
    }

    // API 33+ uses the OnBackInvokedDispatcher registered in onCreate.
    @android.annotation.SuppressLint("GestureBackNavigation")
    @Deprecated("Android 12 and older")
    override fun onBackPressed() = back()

    @Deprecated("Used by the file picker")
    override fun onActivityResult(requestCode: Int, resultCode: Int, data: Intent?) {
        web?.onFilesChosen(resultCode, data)
    }

    // --- The web screens ---

    private fun openWeb(page: String? = null) {
        val address = credentials.server ?: return
        web?.close()
        cover()
        web = WebScreen(
            this, address, bridge,
            onUnreachable = { server.show(address, "Norsona at ${address.substringAfter("://")} doesn't answer.") },
            // On screen: open it again. Out of sight: wait until it is needed. Android often says a
            // page is gone just as the listener comes back, before the window has the focus.
            onCrash = { bridge.forgetPage(); if (onScreen) openWeb(web?.lastPage) },
        ).also {
            root.addView(it.view, 0, FrameLayout.LayoutParams(MATCH_PARENT, MATCH_PARENT))
            it.open(page)
        }
        main.removeCallbacks(showAnyway)
        main.postDelayed(showAnyway, START_PICTURE_MS)
    }

    private fun useServer(address: String) {
        server.hide()
        if (address != credentials.server) {
            PlaybackService.current?.cast?.reset()
            PlaybackService.current?.stop()
            credentials.useServer(address)
        }
        openWeb()
    }

    override fun onFirstScreen() {
        BuildHooks.log("first-screen")
        web?.whenDrawn(::showPage)
    }

    /** Back from elsewhere: a page too busy to draw is black, so the start picture stands in for it. */
    private fun waitForPage() {
        val page = web ?: return
        if (cover.visibility == View.VISIBLE) return // still opening
        main.removeCallbacks(showCover)
        main.postDelayed(showCover, PAGE_ANSWER_MS)
        page.whenDrawn { if (page === web) showPage() }
    }

    private fun cover() {
        main.removeCallbacks(showCover)
        main.removeCallbacks(showSpinner)
        cover.animate().cancel()
        cover.alpha = 1f
        cover.visibility = View.VISIBLE
        spinner.animate().cancel()
        spinner.alpha = 0f
        main.postDelayed(showSpinner, SPINNER_AFTER_MS)
        BuildHooks.log("cover")
    }

    private fun showPage() {
        main.removeCallbacks(showAnyway)
        main.removeCallbacks(showCover)
        main.removeCallbacks(showSpinner)
        if (cover.visibility != View.VISIBLE) return
        BuildHooks.log("page-shown")
        cover.animate().alpha(0f).setDuration(150).withEndAction { cover.visibility = View.GONE }
    }

    override fun onTheme(dark: Boolean) {
        this.dark = dark
        WindowCompat.getInsetsController(window, root)?.run {
            isAppearanceLightStatusBars = !dark
            isAppearanceLightNavigationBars = !dark
        }
        // What shows for a moment beside the page: rotating, the keyboard.
        root.setBackgroundColor(getColor(if (dark) R.color.background_dark else R.color.background_light))
    }

    override fun changeServer() = server.show(credentials.server, null)

    // --- Back ---

    private fun back() {
        if (server.isShown) {
            if (web != null && !server.isProblem) server.hide() else moveTaskToBack(true)
            return
        }
        // The page answers; one that doesn't must not hold the listener here.
        if (bridge.back()) main.postDelayed(leaveAnyway, BACK_ANSWER_MS) else moveTaskToBack(true)
    }

    override fun onBackResult(handled: Boolean) {
        main.removeCallbacks(leaveAnyway)
        if (!handled) moveTaskToBack(true) // not closed: it opens again as it was
    }

    // --- Edges and output ---

    private fun useInsets(insets: WindowInsetsCompat) {
        val bars = insets.getInsets(WindowInsetsCompat.Type.systemBars() or WindowInsetsCompat.Type.displayCutout())
        val keyboard = insets.getInsets(WindowInsetsCompat.Type.ime()).bottom
        val density = resources.displayMetrics.density
        // With the keyboard up the page is made shorter, as a browser does, and touches no edge at the bottom.
        root.setPadding(0, 0, 0, keyboard)
        server.view.setPadding(bars.left, bars.top, bars.right, if (keyboard > 0) 0 else bars.bottom)
        bridge.setInsets(bars.top / density, bars.right / density, if (keyboard > 0) 0f else bars.bottom / density, bars.left / density)
    }

    override fun chooseCast() { PlaybackService.current?.cast?.choose(this, dark) }

    override fun chooseOutput() {
        // Android 10 and older, and a few phones, have no such list.
        if (!SystemOutputSwitcherDialogController.showDialog(this)) startActivity(Intent(Settings.ACTION_BLUETOOTH_SETTINGS))
    }

    private fun mainExecutorCompat() = java.util.concurrent.Executor(main::post)

    private companion object {
        const val PAGE = "page"
        const val START_PICTURE_MS = 6_000L
        const val PAGE_ANSWER_MS = 250L
        const val SPINNER_AFTER_MS = 500L
        const val BACK_ANSWER_MS = 400L
    }
}
