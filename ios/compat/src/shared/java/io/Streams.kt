package java.io

import okio.Buffer

typealias IOException = okio.IOException
typealias FileNotFoundException = okio.FileNotFoundException

open class InterruptedIOException(message: String? = null) : IOException(message)

interface Closeable : AutoCloseable

abstract class InputStream : Closeable {
    /** The next byte, or -1 at the end. */
    abstract fun read(): Int

    open fun read(buffer: ByteArray): Int = read(buffer, 0, buffer.size)

    open fun read(buffer: ByteArray, offset: Int, length: Int): Int {
        if (length == 0) return 0
        var count = 0
        while (count < length) {
            val next = read()
            if (next < 0) break
            buffer[offset + count++] = next.toByte()
        }
        return if (count == 0) -1 else count
    }

    open fun available(): Int = 0
    override fun close() = Unit

    fun copyTo(out: OutputStream, bufferSize: Int = 64 * 1024): Long {
        val buffer = ByteArray(bufferSize)
        var total = 0L
        while (true) {
            val count = read(buffer)
            if (count < 0) return total
            out.write(buffer, 0, count)
            total += count
        }
    }

    fun readBytes(): ByteArray = ByteArrayOutputStream().also { copyTo(it) }.toByteArray()
    fun readAllBytes(): ByteArray = readBytes()

    fun skip(count: Long): Long {
        val buffer = ByteArray(8 * 1024)
        var left = count
        while (left > 0) {
            val read = read(buffer, 0, minOf(left, buffer.size.toLong()).toInt())
            if (read < 0) break
            left -= read
        }
        return count - left
    }
}

abstract class OutputStream : Closeable {
    abstract fun write(value: Int)
    open fun write(buffer: ByteArray) = write(buffer, 0, buffer.size)
    open fun write(buffer: ByteArray, offset: Int, length: Int) {
        for (at in offset until offset + length) write(buffer[at].toInt())
    }

    open fun flush() = Unit
    override fun close() = Unit
}

open class ByteArrayInputStream(private val bytes: ByteArray, private var at: Int = 0, length: Int = bytes.size) : InputStream() {
    private val end = minOf(at + length, bytes.size)

    override fun read(): Int = if (at < end) bytes[at++].toInt() and 0xFF else -1

    override fun read(buffer: ByteArray, offset: Int, length: Int): Int {
        if (length == 0) return 0
        val count = minOf(length, end - at)
        if (count <= 0) return -1
        bytes.copyInto(buffer, offset, at, at + count)
        at += count
        return count
    }

    override fun available(): Int = end - at
}

open class ByteArrayOutputStream(@Suppress("UNUSED_PARAMETER") size: Int = 32) : OutputStream() {
    private val buffer = Buffer()

    override fun write(value: Int) {
        buffer.writeByte(value)
    }

    override fun write(buffer: ByteArray, offset: Int, length: Int) {
        this.buffer.write(buffer, offset, length)
    }

    fun size(): Int = buffer.size.toInt()
    fun toByteArray(): ByteArray = buffer.copy().readByteArray()
    fun reset() = buffer.clear()
    override fun toString(): String = toByteArray().decodeToString()
}

open class BufferedInputStream(private val input: InputStream, size: Int = 32 * 1024) : InputStream() {
    private val buffer = ByteArray(size)
    private var at = 0
    private var end = 0

    private fun fill(): Boolean {
        if (at < end) return true
        at = 0
        end = maxOf(input.read(buffer, 0, buffer.size), 0)
        return end > 0
    }

    override fun read(): Int = if (fill()) buffer[at++].toInt() and 0xFF else -1

    override fun read(buffer: ByteArray, offset: Int, length: Int): Int {
        if (length == 0) return 0
        if (!fill()) return -1
        val count = minOf(length, end - at)
        this.buffer.copyInto(buffer, offset, at, at + count)
        at += count
        return count
    }

    override fun available(): Int = end - at + input.available()
    override fun close() = input.close()
}

class InputStreamReader(internal val input: InputStream, @Suppress("UNUSED_PARAMETER") charset: opd.jvm.Charset = opd.jvm.Charsets.UTF_8)

/** Reads UTF-8 lines as soon as they are there. A line ends with a line feed, a carriage return or both. */
class BufferedReader internal constructor(input: InputStream) : Closeable {
    constructor(reader: InputStreamReader) : this(reader.input)

    private val source = if (input is BufferedInputStream) input else BufferedInputStream(input)
    private var returned = false

    fun readLine(): String? {
        val line = Buffer()
        while (true) {
            val next = source.read()
            if (returned) {
                returned = false
                if (next == '\n'.code) continue
            }
            when (next) {
                -1 -> return if (line.size == 0L) null else line.readUtf8()
                '\r'.code -> returned = true
                '\n'.code -> Unit
                else -> {
                    line.writeByte(next)
                    continue
                }
            }
            return line.readUtf8()
        }
    }

    /** One code point at a time; whoever asks for more calls again. */
    fun read(into: CharArray, offset: Int, length: Int): Int {
        if (length == 0) return 0
        var first = source.read()
        if (returned && first == '\n'.code) first = source.read()
        returned = false
        if (first < 0) return -1
        val more = if (first >= 0xF0) 3 else if (first >= 0xE0) 2 else if (first >= 0xC0) 1 else 0
        val text = (byteArrayOf(first.toByte()) + ByteArray(more) { source.read().toByte() }).decodeToString()
        if (text.length > length) throw IOException("no room for a pair of surrogates")
        text.forEachIndexed { at, char -> into[offset + at] = char }
        return text.length
    }

    fun readText(): String = source.readBytes().decodeToString()
    fun lineSequence(): Sequence<String> = generateSequence { readLine() }
    override fun close() = source.close()
}

fun InputStream.buffered(): BufferedInputStream = this as? BufferedInputStream ?: BufferedInputStream(this)
