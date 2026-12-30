package app.aurora.player

import androidx.media3.common.C
import org.junit.Assert.assertEquals
import org.junit.Test
import java.nio.ByteBuffer
import java.nio.ByteOrder

class PcmTest {
    private fun convert(encoding: Int, gain: Float = 1f, write: ByteBuffer.() -> Unit): Float {
        val input = ByteBuffer.allocate(4).order(ByteOrder.LITTLE_ENDIAN).apply(write).apply { flip() }
        val output = ByteBuffer.allocate(4).order(ByteOrder.LITTLE_ENDIAN)
        Pcm.toFloat(input, encoding, gain, output)
        assertEquals(0, input.remaining())
        return output.getFloat(0)
    }
    private fun ByteBuffer.put24(value: Int) { put(value.toByte()); put((value shr 8).toByte()); put((value shr 16).toByte()) }

    @Test fun `every 24-bit step survives, both signs`() {
        for (value in listOf(1, -1, 255, -256, 0x7fffff, -0x800000, 1_234_567, -7_654_321)) {
            assertEquals(value, (convert(C.ENCODING_PCM_24BIT) { put24(value) } * 8_388_608f).toInt())
        }
    }
    @Test fun `16 and 32 bits land on the same scale`() {
        assertEquals(-0.5f, convert(C.ENCODING_PCM_16BIT) { putShort(-16_384) }, 0f)
        assertEquals(-0.5f, convert(C.ENCODING_PCM_32BIT) { putInt(-1_073_741_824) }, 0f)
        assertEquals(-0.5f, convert(C.ENCODING_PCM_FLOAT) { putFloat(-0.5f) }, 0f)
    }
    @Test fun `loudness works on all of them`() =
        assertEquals(0.25f, convert(C.ENCODING_PCM_24BIT, gain = 0.5f) { put24(0x400000) }, 0f)
}
