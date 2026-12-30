package app.aurora.player

import org.json.JSONObject
import kotlin.math.max
import kotlin.math.min
import kotlin.math.pow

/** The listener's choices in Settings → Playback, as the web screens send them. */
data class PlayerSettings(
    val quality: String = "auto",
    val originalOnAuto: Boolean = true,
    val repeat: String = "none",
    val adjustLoudness: Boolean = true,
    val byAlbum: Boolean = false,
    val targetLufs: Double = LoudnessGain.DEFAULT_TARGET_LUFS,
    val preampDb: Double = 0.0,
) {
    /** The gain in dB for one track, or null to leave the sound alone. */
    fun gainDb(loudness: Loudness?): Double? {
        if (!adjustLoudness || loudness == null) return null
        // An album not measured yet goes by the track, as in the web app.
        val measured = if (byAlbum && loudness.albumLufs != null) loudness.copy(lufs = loudness.albumLufs) else loudness
        return LoudnessGain.db(measured, targetLufs, preampDb)
    }

    companion object {
        fun of(json: JSONObject): PlayerSettings {
            val loudness = json.getJSONObject("loudness")
            return PlayerSettings(
                quality = json.getString("quality"),
                originalOnAuto = json.optBoolean("originalOnAuto", true),
                repeat = json.getString("repeat"),
                adjustLoudness = loudness.getBoolean("enabled"),
                byAlbum = loudness.getString("mode") == "album",
                targetLufs = loudness.getDouble("targetLufs"),
                preampDb = loudness.getDouble("preampDb"),
            )
        }
    }
}

/** The same sums as `computeLoudnessGainDb` in src/utils/loudness.ts. Keep the two in step. */
object LoudnessGain {
    /** The default of `loudnessTargetLufs` in src/store/index.ts. */
    const val DEFAULT_TARGET_LUFS = -18.0
    private const val MIN_DB = -15.0
    private const val MAX_DB = 15.0
    private const val TRUE_PEAK_CEILING_DBTP = -1.0

    /** The gain in dB, or null to leave the sound alone. */
    fun db(loudness: Loudness?, targetLufs: Double, preampDb: Double = 0.0): Double? {
        if (loudness == null || !loudness.lufs.isFinite()) return null
        var gain = targetLufs - loudness.lufs + preampDb
        val peak = loudness.truePeakDbfs
        if (peak != null && peak.isFinite() && peak + gain > TRUE_PEAK_CEILING_DBTP) gain = TRUE_PEAK_CEILING_DBTP - peak
        return max(MIN_DB, min(MAX_DB, gain))
    }

    fun linear(db: Double?): Float = if (db == null || !db.isFinite()) 1f else 10.0.pow(db / 20).toFloat()
}
