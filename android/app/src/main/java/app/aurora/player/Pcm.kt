package app.aurora.player

import androidx.annotation.OptIn
import androidx.media3.common.C
import androidx.media3.common.util.UnstableApi
import java.nio.ByteBuffer

/**
 * Every decoder's sound as 32-bit float, which holds 24 bits exactly. One
 * format for everything also means Android's output isn't opened anew when a
 * 16-bit song follows a 24-bit one.
 */
@OptIn(UnstableApi::class)
object Pcm {
    fun bytesPerSample(encoding: Int): Int? = when (encoding) {
        C.ENCODING_PCM_16BIT -> 2
        C.ENCODING_PCM_24BIT -> 3
        C.ENCODING_PCM_32BIT, C.ENCODING_PCM_FLOAT -> 4
        else -> null
    }

    /** Reads what remains in [input] and writes it to [output], times [gain]. Both in the phone's own byte order. */
    fun toFloat(input: ByteBuffer, encoding: Int, gain: Float, output: ByteBuffer) {
        when (encoding) {
            C.ENCODING_PCM_16BIT -> while (input.remaining() >= 2) output.putFloat(input.short / 32_768f * gain)
            C.ENCODING_PCM_24BIT -> while (input.remaining() >= 3) {
                val low = input.get().toInt() and 0xff
                val middle = input.get().toInt() and 0xff
                output.putFloat(((input.get().toInt() shl 16) or (middle shl 8) or low) / 8_388_608f * gain)
            }
            C.ENCODING_PCM_32BIT -> while (input.remaining() >= 4) output.putFloat(input.int / 2_147_483_648f * gain)
            C.ENCODING_PCM_FLOAT -> while (input.remaining() >= 4) output.putFloat(input.float * gain)
            else -> error("Not a sound format this reads: $encoding")
        }
    }
}
