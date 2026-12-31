package app.norsona

import android.app.PendingIntent
import android.content.Intent
import androidx.annotation.OptIn
import androidx.media3.common.util.UnstableApi
import androidx.media3.datasource.DataSourceBitmapLoader
import androidx.media3.session.CacheBitmapLoader
import androidx.media3.session.MediaSession
import androidx.media3.session.MediaSessionService

@OptIn(UnstableApi::class)
/** Keeps the music playing with no screen open, and gives Android its notification and controls. */
class PlaybackService : MediaSessionService() {
    private lateinit var session: MediaSession

    override fun onCreate() {
        super.onCreate()
        val player = NorsonaPlayer(this, Credentials(this))
        current = player
        session = MediaSession.Builder(this, player.exo)
            .setBitmapLoader(CacheBitmapLoader(DataSourceBitmapLoader.Builder(this).setDataSourceFactory(player.dataSource).build()))
            .setSessionActivity(
                PendingIntent.getActivity(this, 0, Intent(this, MainActivity::class.java), PendingIntent.FLAG_IMMUTABLE),
            )
            .build()
        player.onControls = { session.player = it }
    }

    override fun onGetSession(controllerInfo: MediaSession.ControllerInfo) = session

    override fun onDestroy() {
        current?.onControls = null
        session.release()
        current?.release()
        current = null
        super.onDestroy()
    }

    companion object {
        /** The running player, for code in this process. Main thread only. */
        var current: NorsonaPlayer? = null
            private set
    }
}
