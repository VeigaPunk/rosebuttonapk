package dev.rosebutton.apk.bridge

/**
 * CRC-32 (IEEE 802.3, reflected poly 0xEDB88320, init 0xFFFFFFFF, final xor) as used by the
 * DualSense over Bluetooth: checksum covers a one-byte seed followed by the report bytes.
 */
object Crc32 {
    const val SEED_INPUT = 0xA1
    const val SEED_OUTPUT = 0xA2
    const val SEED_FEATURE = 0xA3

    private val TABLE = IntArray(256) { n ->
        var c = n
        repeat(8) { c = if ((c and 1) != 0) 0xEDB88320.toInt() xor (c ushr 1) else c ushr 1 }
        c
    }

    private fun update(crcIn: Int, bytes: ByteArray, offset: Int, length: Int): Int {
        var c = crcIn
        val end = offset + length
        var i = offset
        while (i < end) {
            c = TABLE[(c xor (bytes[i].toInt() and 0xff)) and 0xff] xor (c ushr 8)
            i++
        }
        return c
    }

    fun crc32(bytes: ByteArray): Long =
        (update(0xFFFFFFFF.toInt(), bytes, 0, bytes.size) xor 0xFFFFFFFF.toInt()).toLong() and 0xFFFFFFFFL

    fun crc32Seeded(seed: Int, vararg chunks: ByteArray): Long {
        var c = update(0xFFFFFFFF.toInt(), byteArrayOf((seed and 0xff).toByte()), 0, 1)
        for (chunk in chunks) c = update(c, chunk, 0, chunk.size)
        return (c xor 0xFFFFFFFF.toInt()).toLong() and 0xFFFFFFFFL
    }

    fun crc32SeededRange(seed: Int, data: ByteArray, offset: Int, length: Int): Long {
        var c = update(0xFFFFFFFF.toInt(), byteArrayOf((seed and 0xff).toByte()), 0, 1)
        c = update(c, data, offset, length)
        return (c xor 0xFFFFFFFF.toInt()).toLong() and 0xFFFFFFFFL
    }

    data class BtCrcCheck(val stored: Long, val computed: Long, val ok: Boolean)

    /** `data` excludes the report id but ends with the 4-byte little-endian CRC. */
    fun checkBtInputCrc(reportId: Int, data: ByteArray, seed: Int = SEED_INPUT): BtCrcCheck? {
        if (data.size < 4) return null
        val end = data.size - 4
        val stored = u32le(data, end)
        var c = update(0xFFFFFFFF.toInt(), byteArrayOf((seed and 0xff).toByte()), 0, 1)
        c = update(c, byteArrayOf((reportId and 0xff).toByte()), 0, 1)
        c = update(c, data, 0, end)
        val computed = (c xor 0xFFFFFFFF.toInt()).toLong() and 0xFFFFFFFFL
        return BtCrcCheck(stored, computed, stored == computed)
    }

    fun u32le(data: ByteArray, offset: Int): Long =
        (data[offset].toLong() and 0xff) or
            ((data[offset + 1].toLong() and 0xff) shl 8) or
            ((data[offset + 2].toLong() and 0xff) shl 16) or
            ((data[offset + 3].toLong() and 0xff) shl 24)

    fun putU32le(out: ByteArray, offset: Int, value: Long) {
        out[offset] = (value and 0xff).toByte()
        out[offset + 1] = ((value ushr 8) and 0xff).toByte()
        out[offset + 2] = ((value ushr 16) and 0xff).toByte()
        out[offset + 3] = ((value ushr 24) and 0xff).toByte()
    }

    fun s16le(data: ByteArray, offset: Int): Int {
        val v = (data[offset].toInt() and 0xff) or ((data[offset + 1].toInt() and 0xff) shl 8)
        return if (v >= 0x8000) v - 0x10000 else v
    }
}
