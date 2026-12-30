package app.aurora.player

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.os.Build
import android.util.Base64
import org.json.JSONArray
import kotlin.concurrent.thread

/** Commands from the harness: `am broadcast -a app.aurora.player.HARNESS --es do play …`. */
class HarnessReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
        val command = intent.getStringExtra("do")
        val player = PlaybackService.current
        BuildHooks.log("command", "do" to command)
        when (command) {
            "pair" -> pair(context.applicationContext, intent.getStringExtra("server")!!)
            "queue" -> player!!.run {
                val tracks = JSONArray(String(Base64.decode(intent.getStringExtra("tracks"), Base64.DEFAULT))).objects().map(Track::of)
                settings = PlayerSettings(
                    adjustLoudness = intent.getBooleanExtra("loudness", false), originalOnAuto = intent.getBooleanExtra("original", false),
                )
                exo.stop()
                if (intent.getBooleanExtra("record", false)) BuildHooks.Recorder.start()
                setQueue(tracks, intent.getIntExtra("index", 0), intent.getIntExtra("position", 0).toLong(), intent.getStringExtra("quality") ?: "auto")
                play()
            }
            "play" -> player!!.play()
            "pause" -> player!!.pause()
            "next" -> player!!.next()
            "seek" -> player!!.seekTo(intent.getIntExtra("position", 0).toLong())
            "forget-network" -> player!!.network.forget()
            "stop" -> { player!!.exo.stop(); BuildHooks.Recorder.stop() }
            else -> BuildHooks.log("unknown")
        }
    }

    private fun pair(context: Context, server: String) = thread {
        runCatching {
            val key = AuroraApi(server) { null }.pair("Harness ${Build.MODEL}", { code, _ -> BuildHooks.log("pairing", "code" to code) })
            Credentials(context).run { if (this.server != server) useServer(server); saveKey(key.key, key.id, "harness") }
        }.onSuccess { BuildHooks.log("paired") }.onFailure { BuildHooks.log("pairing-failed", "message" to it.message) }
    }
}
