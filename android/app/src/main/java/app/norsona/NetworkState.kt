package app.norsona

import android.content.Context
import android.net.ConnectivityManager
import android.net.ConnectivityManager.RESTRICT_BACKGROUND_STATUS_ENABLED
import android.net.Network
import android.net.NetworkCapabilities
import android.os.Build
import android.os.Handler
import android.os.Looper
import android.os.SystemClock
import android.telephony.CellInfo
import android.telephony.TelephonyManager
import androidx.media3.common.C
import kotlin.math.min

/** What the phone says about its connection. None of it needs a permission the listener has to grant. */
class NetworkState(context: Context) {
    private val connectivity = context.getSystemService(ConnectivityManager::class.java)
    private val prefs = context.getSharedPreferences("network", Context.MODE_PRIVATE)

    private val telephony = context.getSystemService(TelephonyManager::class.java)

    val metered: Boolean get() = connectivity.isActiveNetworkMetered

    /** A warning only: full bars say nothing about speed, so nothing asks for "strong". */
    val weak: Boolean
        @Synchronized get() {
            // Read when asked: Android doesn't announce every change of a mobile signal.
            val now = SystemClock.elapsedRealtime()
            if (now - readAt > READ_AGAIN_MS) { readAt = now; read = isWeak(capabilities) }
            return read
        }
    private var read = false
    private var readAt = -READ_AGAIN_MS - 1
    @Volatile private var capabilities: NetworkCapabilities? = null

    /** An original file has just arrived too slowly, and the measured speed doesn't show it yet: begin with the smallest stream. */
    val slowerThanMeasured: Boolean get() = SystemClock.elapsedRealtime() - slowAt < SLOW_FOR_MS
    @Volatile private var slowAt = -SLOW_FOR_MS
    fun noteSlow() { slowAt = SystemClock.elapsedRealtime() }

    /** Another network, or data now costs money or no longer does. Called on the main thread. */
    var onChange: () -> Unit = {}
    private var before: Pair<Network, Boolean>? = null

    private val callback = object : ConnectivityManager.NetworkCallback() {
        override fun onCapabilitiesChanged(network: Network, capabilities: NetworkCapabilities) {
            this@NetworkState.capabilities = capabilities
            val now = network to !capabilities.hasCapability(NetworkCapabilities.NET_CAPABILITY_NOT_METERED)
            if (now != before) { before = now; onChange() }
        }
    }

    init {
        connectivity.registerDefaultNetworkCallback(callback, Handler(Looper.getMainLooper()))
    }

    fun close() = connectivity.unregisterNetworkCallback(callback)

    private fun isWeak(capabilities: NetworkCapabilities?): Boolean {
        if (capabilities == null || Build.VERSION.SDK_INT < 29) return false
        if (capabilities.hasTransport(NetworkCapabilities.TRANSPORT_WIFI)) {
            val dbm = capabilities.signalStrength
            return dbm != NetworkCapabilities.SIGNAL_STRENGTH_UNSPECIFIED && dbm <= WEAK_WIFI_DBM
        }
        if (!capabilities.hasTransport(NetworkCapabilities.TRANSPORT_CELLULAR)) return false
        // Not every phone answers this, and a level of 0 can also mean "not known".
        val signal = runCatching { telephony?.signalStrength }.getOrNull() ?: return false
        return signal.level <= 1 && signal.cellSignalStrengths.any { it.dbm != CellInfo.UNAVAILABLE }
    }

    /** Data Saver, on a connection that costs money: the smallest stream, as in the PWA. */
    fun ceilingBps(): Int =
        if (metered && connectivity.restrictBackgroundStatus == RESTRICT_BACKGROUND_STATUS_ENABLED) 80_000 else Int.MAX_VALUE

    /**
     * The first guess on this kind of connection: what it managed last time,
     * a little careful, else a modest number. Kept by kind only, never by
     * network name or place.
     */
    @androidx.annotation.OptIn(androidx.media3.common.util.UnstableApi::class)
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

    private companion object {
        const val WEAK_WIFI_DBM = -75
        const val READ_AGAIN_MS = 3_000L
        const val SLOW_FOR_MS = 10_000L
    }
}
