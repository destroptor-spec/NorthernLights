package app.aurora.player

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class BitrateRulesTest {
    private val streams = listOf(73_600, 147_200, 184_000, 368_000) // Aurora's four, with their peaks

    private fun choose(kbps: Long, heldMs: Long = 20_000, current: Int? = null, sinceDown: Long = 999_999, ceiling: Int = Int.MAX_VALUE) =
        BitrateRules.choose(streams, kbps * 1000, heldMs, current, sinceDown, ceiling)

    @Test fun `the first song starts with what fits`() {
        assertEquals(0, choose(40))
        assertEquals(1, choose(220))
        assertEquals(3, choose(5_000))
    }
    @Test fun `no step up without music in reserve`() = assertEquals(1, choose(5_000, heldMs = 5_000, current = 1))
    @Test fun `steps up with a reserve`() = assertEquals(3, choose(5_000, current = 1))
    @Test fun `stays down for a while after stepping down`() = assertEquals(0, choose(5_000, current = 0, sinceDown = 30_000))
    @Test fun `steps down at once when music runs short`() = assertEquals(0, choose(120, heldMs = 8_000, current = 3))
    @Test fun `a deep reserve rides out a slow spell`() = assertEquals(3, choose(120, heldMs = 90_000, current = 3))
    @Test fun `never above the ceiling, whatever the speed or the reserve`() {
        assertEquals(0, choose(50_000, ceiling = 80_000))
        assertEquals(0, choose(50_000, heldMs = 200_000, current = 3, ceiling = 80_000))
    }

    @Test fun `gives up on a segment that would arrive too late`() =
        assertTrue(BitrateRules.abandon(368_000, 10_000, 20_000, 150_000, untilSegmentEndMs = 10_500))
    @Test fun `keeps a slow segment the reserve can wait for`() =
        assertFalse(BitrateRules.abandon(368_000, 10_000, 20_000, 150_000, untilSegmentEndMs = 60_000))
    @Test fun `keeps waiting when nothing arrives at all`() = assertFalse(BitrateRules.abandon(368_000, 10_000, 0, 0, 1_000))
}
