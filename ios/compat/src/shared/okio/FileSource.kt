package okio

import java.io.File

/** What okio gives a file on the JVM. */
fun File.source(): Source {
    val input = inputStream()
    return object : Source {
        private val bytes = ByteArray(32 * 1024)

        override fun read(sink: Buffer, byteCount: Long): Long {
            val count = input.read(bytes, 0, minOf(byteCount, bytes.size.toLong()).toInt())
            if (count > 0) sink.write(bytes, 0, count)
            return count.toLong()
        }

        override fun timeout() = Timeout.NONE
        override fun close() = input.close()
    }
}
