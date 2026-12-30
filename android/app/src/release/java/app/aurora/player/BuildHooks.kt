package app.aurora.player

import android.content.Context
import android.webkit.WebView
import androidx.annotation.OptIn
import androidx.media3.common.util.UnstableApi
import androidx.media3.exoplayer.audio.AudioSink
import androidx.media3.exoplayer.audio.DefaultAudioSink

/** The debug build records and logs here for the test harness. A release build does nothing extra. */
@OptIn(UnstableApi::class)
object BuildHooks {
    fun audioSink(context: Context): AudioSink = DefaultAudioSink.Builder(context).setEnableFloatOutput(true).build()
    fun log(event: String, vararg fields: Pair<String, Any?>) = Unit
    fun attach(web: WebView) = Unit
    fun attach(context: Context, player: AuroraPlayer) = Unit
}
