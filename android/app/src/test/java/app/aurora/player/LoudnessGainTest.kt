package app.aurora.player

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

/** The cases of src/utils/loudness.ts, so the app and the PWA sound the same. */
class LoudnessGainTest {
    @Test fun `quiet music is raised to the target`() = assertEquals(6.0, LoudnessGain.db(Loudness(-20.0, -12.0), -14.0)!!, 1e-9)
    @Test fun `loud music is lowered`() = assertEquals(-6.0, LoudnessGain.db(Loudness(-8.0, 0.0), -14.0)!!, 1e-9)
    @Test fun `peaks stay under the ceiling`() = assertEquals(2.0, LoudnessGain.db(Loudness(-20.0, -3.0), -14.0)!!, 1e-9)
    @Test fun `never more than 15 dB`() = assertEquals(15.0, LoudnessGain.db(Loudness(-50.0, null), -14.0)!!, 1e-9)
    @Test fun `unmeasured music is left alone`() {
        assertNull(LoudnessGain.db(null, -14.0))
        assertEquals(1f, LoudnessGain.linear(null))
    }
}
