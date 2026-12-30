package app.norsona

/**
 * The connection's speed in the first seconds. Media3's meter keeps to its
 * first guess until it has seen 512 KB or two seconds of loading, and a small
 * stream comes in pieces of 26 KB. Adding the pieces up tells sooner.
 */
class EarlySpeed {
    private var bytes = 0L
    private var ms = 0L

    fun add(loadMs: Int, loadedBytes: Long) { ms += loadMs; bytes += loadedBytes }
    fun reset() { bytes = 0; ms = 0 }

    /** Media3's own number is a measurement by now, no longer the first guess. */
    val meterKnows: Boolean get() = bytes >= METER_BYTES || ms >= METER_MS

    /** Null while too little has arrived to tell. */
    val bps: Long? get() = if (bytes < ENOUGH_BYTES || ms == 0L) null else bytes * 8_000 / ms

    private companion object {
        // DefaultBandwidthMeter's thresholds; it keeps them private.
        const val METER_BYTES = 512 * 1024L
        const val METER_MS = 2_000L
        const val ENOUGH_BYTES = 100_000L
    }
}
