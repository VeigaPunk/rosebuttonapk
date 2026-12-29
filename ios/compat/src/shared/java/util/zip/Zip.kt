@file:OptIn(ExperimentalForeignApi::class)

package java.util.zip

import java.io.ByteArrayOutputStream
import java.io.IOException
import java.io.InputStream
import java.io.OutputStream
import kotlinx.cinterop.ExperimentalForeignApi
import kotlinx.cinterop.addressOf
import kotlinx.cinterop.alloc
import kotlinx.cinterop.convert
import kotlinx.cinterop.free
import kotlinx.cinterop.nativeHeap
import kotlinx.cinterop.plus
import kotlinx.cinterop.ptr
import kotlinx.cinterop.reinterpret
import kotlinx.cinterop.usePinned
import kotlinx.datetime.LocalDateTime
import kotlinx.datetime.TimeZone
import kotlinx.datetime.toInstant
import kotlinx.datetime.toLocalDateTime
import platform.zlib.Z_DEFAULT_COMPRESSION
import platform.zlib.Z_DEFAULT_STRATEGY
import platform.zlib.Z_DEFLATED
import platform.zlib.Z_FINISH
import platform.zlib.Z_NO_FLUSH
import platform.zlib.Z_OK
import platform.zlib.Z_STREAM_END
import platform.zlib.crc32
import platform.zlib.deflate
import platform.zlib.deflateEnd
import platform.zlib.deflateInit2
import platform.zlib.inflate
import platform.zlib.inflateEnd
import platform.zlib.inflateInit2
import platform.zlib.z_stream

class ZipException(message: String? = null) : IOException(message)

class ZipEntry(val name: String) {
    var time: Long = -1
    var size: Long = -1
        internal set
    val isDirectory: Boolean get() = name.endsWith('/')
}

private const val LOCAL = 0x04034b50
private const val CENTRAL = 0x02014b50
private const val END = 0x06054b50
private const val DESCRIPTOR = 0x08074b50
private const val UTF8 = 0x800

private fun checksum(before: ULong, bytes: ByteArray, count: Int): ULong =
    if (count == 0) before else bytes.asUByteArray().usePinned { crc32(before.convert(), it.addressOf(0), count.convert()) }.toULong()

/** Writes each entry when it is closed, so its sizes stand in front of it and every reader can take it. */
class ZipOutputStream(private val out: OutputStream) : OutputStream() {
    private class Written(val name: ByteArray, val stamp: Int, val crc: Int, val packed: Int, val size: Int, val at: Int)

    private val done = mutableListOf<Written>()
    private var entry: ZipEntry? = null
    private var content = ByteArrayOutputStream()
    private var at = 0
    private var closed = false

    fun putNextEntry(next: ZipEntry) {
        closeEntry()
        entry = next
        content = ByteArrayOutputStream()
    }

    override fun write(value: Int) = content.write(value)
    override fun write(buffer: ByteArray, offset: Int, length: Int) = content.write(buffer, offset, length)

    fun closeEntry() {
        val next = entry ?: return
        entry = null
        val bytes = content.toByteArray()
        val packed = pack(bytes)
        val written = Written(next.name.encodeToByteArray(), stamp(next.time), checksum(0u, bytes, bytes.size).toInt(), packed.size, bytes.size, at)
        done += written
        ints(LOCAL)
        shorts(20, UTF8, 8)
        ints(written.stamp, written.crc, written.packed, written.size)
        shorts(written.name.size, 0)
        put(written.name)
        put(packed)
    }

    fun finish() {
        closeEntry()
        val start = at
        done.forEach {
            ints(CENTRAL)
            shorts(20, 20, UTF8, 8)
            ints(it.stamp, it.crc, it.packed, it.size)
            shorts(it.name.size, 0, 0, 0, 0)
            ints(0, it.at)
            put(it.name)
        }
        val length = at - start
        ints(END)
        shorts(0, 0, done.size, done.size)
        ints(length, start)
        shorts(0)
    }

    override fun close() {
        if (closed) return
        closed = true
        finish()
        out.flush()
        out.close()
    }

    private fun put(bytes: ByteArray) {
        out.write(bytes, 0, bytes.size)
        at += bytes.size
    }

    private fun ints(vararg values: Int) = values.forEach { value -> put(ByteArray(4) { (value ushr (8 * it)).toByte() }) }
    private fun shorts(vararg values: Int) = values.forEach { value -> put(ByteArray(2) { (value ushr (8 * it)).toByte() }) }

    private fun stamp(time: Long): Int {
        val at = kotlin.time.Instant.fromEpochMilliseconds(if (time < 0) java.time.Instant.now().toEpochMilli() else time)
            .toLocalDateTime(TimeZone.currentSystemDefault())
        if (at.year < 1980) return (1 shl 21) or (1 shl 16)
        val day = ((at.year - 1980) shl 9) or ((at.month.ordinal + 1) shl 5) or at.day
        return (day shl 16) or (at.hour shl 11) or (at.minute shl 5) or (at.second / 2)
    }

    private fun pack(bytes: ByteArray): ByteArray {
        val stream = nativeHeap.alloc<z_stream>()
        val packed = ByteArrayOutputStream()
        val buffer = ByteArray(64 * 1024)
        try {
            stream.zalloc = null
            stream.zfree = null
            stream.opaque = null
            check(deflateInit2(stream.ptr, Z_DEFAULT_COMPRESSION, Z_DEFLATED, -15, 8, Z_DEFAULT_STRATEGY) == Z_OK)
            // An empty array has no address to give; its only output is the end mark.
            val input = if (bytes.isEmpty()) ByteArray(1) else bytes
            input.usePinned { from ->
                stream.next_in = from.addressOf(0).reinterpret()
                stream.avail_in = bytes.size.convert()
                do {
                    val result = buffer.usePinned {
                        stream.next_out = it.addressOf(0).reinterpret()
                        stream.avail_out = buffer.size.convert()
                        deflate(stream.ptr, Z_FINISH)
                    }
                    packed.write(buffer, 0, buffer.size - stream.avail_out.toInt())
                } while (result == Z_OK)
            }
        } finally {
            deflateEnd(stream.ptr)
            nativeHeap.free(stream)
        }
        return packed.toByteArray()
    }
}

/** Reads the entries one after the other as they stand in the file, without its directory at the end. */
class ZipInputStream(private val input: InputStream) : InputStream() {
    private val buffer = ByteArray(32 * 1024)
    private var at = 0
    private var end = 0

    private var stream: z_stream? = null
    private var open = false
    private var stored = 0L
    private var described = false
    private var expectedCrc = 0
    private var crc = 0uL
    private var finished = false

    private fun fill(): Boolean {
        if (at < end) return true
        at = 0
        end = maxOf(input.read(buffer, 0, buffer.size), 0)
        return end > 0
    }

    private fun byte(): Int {
        if (!fill()) throw ZipException("the zip ends too early")
        return buffer[at++].toInt() and 0xFF
    }

    private fun short(): Int = byte() or (byte() shl 8)
    private fun int(): Int = short() or (short() shl 16)
    private fun take(count: Int) = ByteArray(count) { byte().toByte() }

    val nextEntry: ZipEntry? get() {
        closeEntry()
        if (finished || !fill()) return null
        val mark = int()
        if (mark != LOCAL) {
            finished = true
            if (mark != CENTRAL && mark != END) throw ZipException("this is not a zip")
            return null
        }
        short()
        val flags = short()
        val method = short()
        val time = short()
        val day = short()
        expectedCrc = int()
        val packed = int().toLong() and 0xFFFFFFFFL
        val size = int().toLong() and 0xFFFFFFFFL
        val nameLength = short()
        val extraLength = short()
        val name = take(nameLength).let { bytes ->
            if (flags and UTF8 != 0) {
                try {
                    bytes.decodeToString(throwOnInvalidSequence = true)
                } catch (e: CharacterCodingException) {
                    throw IllegalArgumentException("a name in this zip is not UTF-8")
                }
            } else {
                bytes.decodeToString()
            }
        }
        take(extraLength)
        if (flags and 1 != 0) throw ZipException("encrypted ZIP entry not supported")
        described = flags and 8 != 0
        crc = 0u
        open = true
        when (method) {
            0 -> {
                if (described) throw ZipException("only DEFLATED entries can have EXT descriptor")
                stored = packed
            }
            8 -> {
                stored = -1
                stream = nativeHeap.alloc<z_stream>().apply {
                    zalloc = null
                    zfree = null
                    opaque = null
                    next_in = null
                    avail_in = 0u
                    if (inflateInit2(ptr, -15) != Z_OK) throw ZipException("zlib did not start")
                }
            }
            else -> throw ZipException("invalid compression method")
        }
        return ZipEntry(name).also {
            it.size = if (described) -1 else size
            it.time = runCatching {
                LocalDateTime((day ushr 9) + 1980, (day ushr 5) and 15, day and 31, time ushr 11, (time ushr 5) and 63, (time and 31) * 2)
                    .toInstant(TimeZone.currentSystemDefault()).toEpochMilliseconds()
            }.getOrDefault(-1)
        }
    }

    override fun read(): Int {
        val one = ByteArray(1)
        return if (read(one, 0, 1) < 0) -1 else one[0].toInt() and 0xFF
    }

    override fun read(buffer: ByteArray, offset: Int, length: Int): Int {
        if (!open) return -1
        if (length == 0) return 0
        val count = if (stored >= 0) copy(buffer, offset, length) else unpack(buffer, offset, length)
        if (count > 0) crc = checksum(crc, if (offset == 0) buffer else buffer.copyOfRange(offset, offset + count), count) else complete()
        return if (count > 0) count else -1
    }

    private fun copy(into: ByteArray, offset: Int, length: Int): Int {
        if (stored == 0L) return 0
        if (!fill()) throw ZipException("the zip ends too early")
        val count = minOf(length.toLong(), (end - at).toLong(), stored).toInt()
        buffer.copyInto(into, offset, at, at + count)
        at += count
        stored -= count
        return count
    }

    private fun unpack(into: ByteArray, offset: Int, length: Int): Int {
        val z = stream ?: return 0
        while (true) {
            if (!fill()) throw ZipException("the zip ends too early")
            val result = buffer.usePinned { from ->
                into.usePinned { to ->
                    z.next_in = from.addressOf(at).reinterpret()
                    z.avail_in = (end - at).convert()
                    z.next_out = to.addressOf(offset).reinterpret()
                    z.avail_out = length.convert()
                    inflate(z.ptr, Z_NO_FLUSH)
                }
            }
            at = end - z.avail_in.toInt()
            val count = length - z.avail_out.toInt()
            if (result == Z_STREAM_END) {
                freeStream()
                return count
            }
            if (result != Z_OK) throw ZipException("the zip is damaged")
            if (count > 0) return count
        }
    }

    private fun complete() {
        open = false
        if (described) {
            val first = int()
            expectedCrc = if (first == DESCRIPTOR) int() else first
            int()
            int()
        }
        if (crc.toInt() != expectedCrc) throw ZipException("invalid entry CRC")
    }

    fun closeEntry() {
        val rest = ByteArray(32 * 1024)
        while (open) read(rest, 0, rest.size)
    }

    private fun freeStream() {
        stream?.let {
            inflateEnd(it.ptr)
            nativeHeap.free(it)
        }
        stream = null
    }

    override fun close() {
        freeStream()
        open = false
        input.close()
    }
}
