package app.norsona

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class EarlySpeedTest {
    private val speed = EarlySpeed()
    private fun pieces(count: Int, ms: Int = 40) = repeat(count) { speed.add(ms, 26_500) }

    @Test fun `one piece is too little to tell`() { pieces(1); assertNull(speed.bps) }
    @Test fun `four small pieces tell, long before Media3's meter does`() {
        pieces(4)
        assertEquals(5_300_000L, speed.bps)
        assertFalse(speed.meterKnows)
    }
    @Test fun `the meter knows after 512 KB, or two seconds of loading`() {
        pieces(20); assertTrue(speed.meterKnows)
        speed.reset(); assertFalse(speed.meterKnows)
        pieces(2, ms = 1_000); assertTrue(speed.meterKnows)
    }
    @Test fun `another network starts over`() { pieces(10); speed.reset(); assertNull(speed.bps) }
}
