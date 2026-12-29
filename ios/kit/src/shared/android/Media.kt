/** As much of Android's media classes as `VideoCompose` uses to look into a file. */
package android.media

import android.graphics.Bitmap
import dev.rosebutton.apk.phone
import java.io.IOException
import org.json.JSONObject

class MediaFormat internal constructor(private val values: Map<String, Any>) {
    fun containsKey(name: String) = name in values
    fun getString(name: String): String? = values[name] as? String
    fun getInteger(name: String): Int = (values.getValue(name) as Number).toInt()
    fun getLong(name: String): Long = (values.getValue(name) as Number).toLong()
    fun getFloat(name: String): Float = (values.getValue(name) as Number).toFloat()

    companion object {
        const val KEY_MIME = "mime"
        const val KEY_WIDTH = "width"
        const val KEY_HEIGHT = "height"
        const val KEY_ROTATION = "rotation-degrees"
        const val KEY_DURATION = "durationUs"
        const val KEY_FRAME_RATE = "frame-rate"
        const val KEY_SAMPLE_RATE = "sample-rate"
        const val KEY_CHANNEL_COUNT = "channel-count"
        const val KEY_PCM_ENCODING = "pcm-encoding"
        const val MIMETYPE_AUDIO_AAC = "audio/mp4a-latm"
        const val MIMETYPE_AUDIO_RAW = "audio/raw"
    }
}

private fun ask(path: String): JSONObject {
    val told = JSONObject(phone.media(path))
    if (told.has("problem")) throw IOException(told.getString("problem"))
    return told
}

class MediaExtractor {
    var path = ""
        private set
    private var tracks = emptyList<MediaFormat>()
    val trackCount: Int get() = tracks.size

    fun setDataSource(path: String) {
        this.path = path
        val all = ask(path).getJSONArray("tracks")
        tracks = (0 until all.length()).map { at -> all.getJSONObject(at).let { track -> MediaFormat(track.keySet().associateWith(track::get)) } }
    }

    fun getTrackFormat(at: Int) = tracks[at]
    fun release() = Unit

    companion object {
        const val SAMPLE_FLAG_SYNC = 1
        const val SAMPLE_FLAG_ENCRYPTED = 2
        const val SAMPLE_FLAG_PARTIAL_FRAME = 4
    }
}

object MediaCodec {
    const val BUFFER_FLAG_KEY_FRAME = 1
    const val BUFFER_FLAG_PARTIAL_FRAME = 8
}

class MediaMetadataRetriever {
    private var path = ""

    fun setDataSource(path: String) {
        this.path = path
    }

    fun extractMetadata(key: Int): String? = ask(path).optString(if (key == METADATA_KEY_DURATION) "durationMs" else "mime").ifEmpty { null }
    fun getFrameAtTime(us: Long, @Suppress("UNUSED_PARAMETER") option: Int): Bitmap? = Bitmap.read(path, us / 1000)
    fun release() = Unit

    companion object {
        const val METADATA_KEY_DURATION = 9
        const val METADATA_KEY_MIMETYPE = 12
        const val OPTION_CLOSEST_SYNC = 2
        const val OPTION_CLOSEST = 3
    }
}
