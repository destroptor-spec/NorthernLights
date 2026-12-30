package app.aurora.player

import android.content.Context
import android.net.ConnectivityManager
import android.net.ConnectivityManager.RESTRICT_BACKGROUND_STATUS_ENABLED
import androidx.media3.common.C
import kotlin.math.min

/** What the phone says about its connection. None of it needs a permission the listener has to grant. */
class NetworkState(context: Context) {
    private val connectivity = context.getSystemService(ConnectivityManager::class.java)
    private val prefs = context.getSharedPreferences("network", Context.MODE_PRIVATE)

    val metered: Boolean get() = connectivity.isActiveNetworkMetered

    /** Data Saver, on a connection that costs money: the smallest stream, as in the PWA. */
    fun ceilingBps(): Int =
        if (metered && connectivity.restrictBackgroundStatus == RESTRICT_BACKGROUND_STATUS_ENABLED) 80_000 else Int.MAX_VALUE

    /**
     * The first guess on this kind of connection: what it managed last time,
     * a little careful, else a modest number. Kept by kind only, never by
     * network name or place.
     */
    fun firstGuessBps(kind: Int): Long {
        val remembered = prefs.getLong(kind.toString(), 0)
        if (remembered > 0) return remembered * 7 / 10
        return when (kind) {
            C.NETWORK_TYPE_WIFI, C.NETWORK_TYPE_ETHERNET -> 300_000
            else -> 100_000 // any mobile connection can be slow, 5G too
        }
    }

    fun remember(kind: Int, speedBps: Long) = prefs.edit().putLong(kind.toString(), min(speedBps, 20_000_000)).apply()

    fun forget() = prefs.edit().clear().commit()
}
