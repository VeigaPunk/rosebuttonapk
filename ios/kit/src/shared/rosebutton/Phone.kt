package dev.rosebutton.apk

import android.graphics.Rect
import kotlin.concurrent.Volatile

class PictureSize(val width: Int, val height: Int, val alpha: Boolean)

/** [source] of the picture at [path], or of the video's frame at [atMs] when that is not negative, goes to [target] on a black [width] by [height]. */
class Drawing(val path: String, val atMs: Long, val source: Rect, val target: Rect, val width: Int, val height: Int, val png: Boolean, val quality: Int, val file: String)

/** What only the iPhone's own frameworks can do. The app does it in Swift. A returned text says what went wrong. */
interface Phone {
    /** `{"mime", "durationMs", "tracks": [{…}]}` with Android's names for what a track has, or `{"problem"}`. */
    fun media(path: String): String

    /** The size it has when it stands upright. */
    fun pictureSize(path: String, atMs: Long): PictureSize?
    fun draw(drawing: Drawing): Boolean

    /** Writes an MP4 with the track number `tracks[i]` of each file `paths[i]`, copied as it is. */
    fun compose(paths: List<String>, tracks: List<Int>, file: String): String?
    fun encodeAac(path: String, track: Int, bitrate: Int, file: String): String?

    fun share(path: String): String?
    fun open(address: String): Boolean

    /** 32 random bytes in hex, made at the first use and kept in the Keychain; null when that is not to be had. */
    fun masterKey(): String?

    /** Gives an output report to the controller; false when there is none. */
    fun send(orders: PadOrders): Boolean
}

private object Missing : Phone {
    override fun media(path: String) = """{"problem":"not there"}"""
    override fun pictureSize(path: String, atMs: Long): PictureSize? = null
    override fun draw(drawing: Drawing) = false
    override fun compose(paths: List<String>, tracks: List<Int>, file: String) = "not there"
    override fun encodeAac(path: String, track: Int, bitrate: Int, file: String) = "not there"
    override fun share(path: String) = "not there"
    override fun open(address: String) = false
    override fun masterKey(): String? = null
    override fun send(orders: PadOrders) = false
}

@Volatile
internal var phone: Phone = Missing

/** A [Drawing]'s corners, for Swift, where the name of [Rect] depends on how the framework is built. */
fun box(left: Int, top: Int, right: Int, bottom: Int) = Rect(left, top, right, bottom)
