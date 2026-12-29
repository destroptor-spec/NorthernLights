package app.aurora.player

import org.junit.Assert.assertEquals
import org.junit.Test

class GaplessTest {
    @Test fun `HLS loses the empty frame and the filling`() = assertEquals(Gapless.Trim(1024, 208), Gapless.hls(12.0, 44_100, true))
    @Test fun `starting inside a song cuts only the end`() = assertEquals(Gapless.Trim(0, 208), Gapless.hls(12.0, 44_100, false))
    @Test fun `whole frames need no filling`() = assertEquals(Gapless.Trim(1024, 0), Gapless.hls(1024.0 / 48_000 * 100, 48_000, true))
    @Test fun `an unknown length cuts nothing at the end`() = assertEquals(0, Gapless.hls(0.0, 44_100, true).end)
    @Test fun `the software MP3 decoder's delay isn't cut twice`() =
        assertEquals(Gapless.Trim(576, 1296), Gapless.mp3(1105, 767, "c2.android.mp3.decoder"))
    @Test fun `other MP3 decoders are left to Media3`() = assertEquals(Gapless.Trim(1105, 767), Gapless.mp3(1105, 767, "c2.vendor.mp3"))
}
