package app.aurora.player

import android.content.Context
import android.media.MediaRouter

/** Where Android sends the music now, by the name it shows itself. Needs no permission. */
class OutputName(context: Context, private val onChange: (name: String, kind: String) -> Unit) {
    private val router = context.getSystemService(MediaRouter::class.java)
    private val listener = object : MediaRouter.SimpleCallback() {
        override fun onRouteSelected(router: MediaRouter, type: Int, info: MediaRouter.RouteInfo) = tell()
        override fun onRouteUnselected(router: MediaRouter, type: Int, info: MediaRouter.RouteInfo) = tell()
        override fun onRouteChanged(router: MediaRouter, info: MediaRouter.RouteInfo) = tell()
    }

    fun start() {
        router.addCallback(MediaRouter.ROUTE_TYPE_LIVE_AUDIO, listener)
        tell()
    }

    fun stop() = router.removeCallback(listener)

    private fun tell() {
        val route = router.getSelectedRoute(MediaRouter.ROUTE_TYPE_LIVE_AUDIO) ?: return
        val kind = when (route.deviceType) {
            MediaRouter.RouteInfo.DEVICE_TYPE_BLUETOOTH -> "bluetooth"
            MediaRouter.RouteInfo.DEVICE_TYPE_UNKNOWN -> "phone"
            else -> "other"
        }
        onChange(route.name?.toString().orEmpty().ifEmpty { "This phone" }, kind)
    }
}
