/** As much of Android's graphics as `ImageNormalize` uses: a part of a picture drawn on black and written to a file. */
package android.graphics

import dev.rosebutton.apk.Drawing
import dev.rosebutton.apk.phone
import java.io.FileOutputStream

class Bitmap private constructor(val width: Int, val height: Int, private val alpha: Boolean, private val path: String, private val atMs: Long) {
    enum class Config { ARGB_8888 }
    enum class CompressFormat { JPEG, PNG }

    internal var from: Bitmap? = null
    internal var source = Rect(0, 0, 0, 0)
    internal var target = Rect(0, 0, 0, 0)

    fun hasAlpha() = alpha
    fun recycle() = Unit

    /** Decoding, drawing and encoding all happen here, in one call of the iPhone's side. */
    fun compress(format: CompressFormat, quality: Int, out: FileOutputStream): Boolean {
        val from = from ?: return false
        return phone.draw(Drawing(from.path, from.atMs, source, target, width, height, format == CompressFormat.PNG, quality, out.path))
    }

    companion object {
        fun createBitmap(width: Int, height: Int, @Suppress("UNUSED_PARAMETER") config: Config) = Bitmap(width, height, false, "", -1)

        /** The picture in [path], or the frame of a video at [atMs]. */
        internal fun read(path: String, atMs: Long): Bitmap? = phone.pictureSize(path, atMs)?.let { Bitmap(it.width, it.height, it.alpha, path, atMs) }
    }
}

object BitmapFactory {
    class Options {
        var inJustDecodeBounds = false
        var inSampleSize = 1
        var inPreferredConfig = Bitmap.Config.ARGB_8888
        var outWidth = -1
        var outHeight = -1
    }

    /** Never sampled down: nothing is decoded before it is drawn. */
    fun decodeFile(path: String, options: Options): Bitmap? = Bitmap.read(path, -1)?.also {
        options.outWidth = it.width
        options.outHeight = it.height
    }
}

class Rect(val left: Int, val top: Int, val right: Int, val bottom: Int) {
    val width: Int get() = right - left
    val height: Int get() = bottom - top
}

object Color {
    const val BLACK = -0x1000000
}

class Paint(@Suppress("UNUSED_PARAMETER") flags: Int) {
    companion object {
        const val ANTI_ALIAS_FLAG = 1
        const val FILTER_BITMAP_FLAG = 2
    }
}

class Canvas(private val on: Bitmap) {
    /** The background is black anyway. */
    fun drawColor(@Suppress("UNUSED_PARAMETER") color: Int) = Unit

    fun drawBitmap(bitmap: Bitmap, source: Rect, target: Rect, @Suppress("UNUSED_PARAMETER") paint: Paint) {
        on.from = bitmap
        on.source = source
        on.target = target
    }
}
