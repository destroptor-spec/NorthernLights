package app.aurora.player

/**
 * How Auto chooses, without any Android in it, so every rule can be tested.
 * See "How Auto chooses the bitrate" in docs/universal-listener.md.
 */
object BitrateRules {
    /** Use this much of the measured speed. The rest covers the ups and downs. */
    private const val USABLE = 0.7
    /** Music held before a better stream is tried. */
    private const val SAFE_TO_STEP_UP_MS = 10_000L
    /** With this much music held, a slower network is no reason to change yet. */
    private const val DEEP_RESERVE_MS = 60_000L
    /** After stepping down, stay there this long. */
    const val HOLD_AFTER_STEP_DOWN_MS = 60_000L

    /**
     * Which stream to load next.
     *
     * @param bitrates bits per second, lowest first
     * @param current the stream loaded last, or null at the start of a song
     */
    fun choose(bitrates: List<Int>, speedBps: Long, heldMs: Long, current: Int?, sinceStepDownMs: Long, ceilingBps: Int): Int {
        val allowed = bitrates.indexOfLast { it <= ceilingBps }.coerceAtLeast(0)
        val fits = bitrates.indexOfLast { it <= speedBps * USABLE }.coerceIn(0, allowed)
        if (current == null || current > allowed) return fits
        return when {
            fits > current && (heldMs < SAFE_TO_STEP_UP_MS || sinceStepDownMs < HOLD_AFTER_STEP_DOWN_MS) -> current
            fits < current && heldMs > DEEP_RESERVE_MS -> current
            else -> fits
        }
    }

    /**
     * Whether to give up on a segment that is still loading. Part of a segment
     * can already play, so what counts is whether the rest arrives before the
     * music reaches the segment's end.
     *
     * @param speedBps measured while this segment's data was arriving, so time spent waiting for the server is left out
     */
    fun abandon(bitrateBps: Int, segmentMs: Long, loadedBytes: Long, speedBps: Long, untilSegmentEndMs: Long): Boolean {
        if (speedBps <= 0) return false // nothing arrives at all: a smaller stream wouldn't either
        val remainingBits = (bitrateBps * segmentMs / 1000 - loadedBytes * 8).coerceAtLeast(0)
        return remainingBits * 1000 / speedBps > untilSegmentEndMs - SAFETY_MS
    }

    private const val SAFETY_MS = 500L
}
