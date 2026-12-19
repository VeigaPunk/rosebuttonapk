package dev.rosebutton.apk

import dev.rosebutton.apk.bridge.GeneratedMediaRoute
import dev.rosebutton.apk.bridge.GeneratedRangeResult
import java.io.File
import java.io.FileInputStream
import java.io.IOException
import java.io.InputStream

/** Pure-JVM response plan for a stored generated media file (GET/HEAD + single Range). */
data class GeneratedMediaPlan(
    val status: Int,
    val reason: String,
    val headers: Map<String, String>,
    val range: GeneratedRangeResult?,
)

object GeneratedMediaServing {
    fun plan(mime: String, totalBytes: Long, rangeHeader: String?): GeneratedMediaPlan {
        val headers = LinkedHashMap<String, String>()
        headers["Cache-Control"] = "no-store"
        headers["X-Content-Type-Options"] = "nosniff"
        val supportsRange = GeneratedMediaRoute.supportsRange(mime)
        if (supportsRange) headers["Accept-Ranges"] = "bytes"
        val result = if (supportsRange) {
            GeneratedMediaRoute.parseRange(rangeHeader, totalBytes)
        } else {
            GeneratedRangeResult(200, 0L, totalBytes - 1L, totalBytes)
        }
        return when (result.status) {
            416 -> {
                headers["Content-Range"] = "bytes */$totalBytes"
                headers["Content-Length"] = "0"
                GeneratedMediaPlan(416, "Range Not Satisfiable", headers, result)
            }
            206 -> {
                headers["Content-Range"] = "bytes ${result.start}-${result.endInclusive}/$totalBytes"
                headers["Content-Length"] = result.length.toString()
                GeneratedMediaPlan(206, "Partial Content", headers, result)
            }
            else -> {
                headers["Content-Length"] = totalBytes.toString()
                GeneratedMediaPlan(200, "OK", headers, result)
            }
        }
    }

    /** Open [file] positioned at the start of [range] and bounded to its length. */
    fun openRange(file: File, range: GeneratedRangeResult): InputStream {
        val stream = FileInputStream(file)
        try {
            skipFully(stream, range.start)
            return BoundedInputStream(stream, range.length)
        } catch (t: Throwable) {
            runCatching { stream.close() }
            throw t
        }
    }

    private fun skipFully(stream: InputStream, count: Long) {
        var remaining = count
        while (remaining > 0L) {
            val skipped = stream.skip(remaining)
            if (skipped > 0L) {
                remaining -= skipped
                continue
            }
            if (stream.read() < 0) throw IOException("unexpected EOF while seeking")
            remaining -= 1L
        }
    }

    private class BoundedInputStream(
        private val delegate: InputStream,
        private var remaining: Long,
    ) : InputStream() {
        override fun read(): Int {
            if (remaining <= 0L) return -1
            val value = delegate.read()
            if (value >= 0) remaining -= 1L
            return value
        }

        override fun read(b: ByteArray, off: Int, len: Int): Int {
            if (len == 0) return 0
            if (remaining <= 0L) return -1
            val toRead = minOf(len.toLong(), remaining).toInt()
            val n = delegate.read(b, off, toRead)
            if (n > 0) remaining -= n.toLong()
            return n
        }

        override fun available(): Int = minOf(delegate.available().toLong(), remaining).toInt()

        override fun close() {
            delegate.close()
        }
    }
}
