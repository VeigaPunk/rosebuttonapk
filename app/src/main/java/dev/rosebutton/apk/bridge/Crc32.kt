package dev.rosebutton.apk.bridge

import java.util.zip.CRC32

/**
 * CRC-32 (IEEE 802.3, reflected poly 0xEDB88320, init 0xFFFFFFFF, final xor) as used by the
 * DualSense over Bluetooth: checksum covers a one-byte seed followed by the report bytes.
 */
object Crc32 {
    const val SEED_INPUT = 0xA1
    const val SEED_OUTPUT = 0xA2
    const val SEED_FEATURE = 0xA3

    /** Platform CRC-32 already primed with the one-byte [seed]. */
    private fun seeded(seed: Int) = CRC32().apply { update(seed and 0xff) }

    fun crc32(bytes: ByteArray): Long = CRC32().apply { update(bytes) }.value

    fun crc32Seeded(seed: Int, vararg chunks: ByteArray): Long =
        seeded(seed).apply { for (chunk in chunks) update(chunk) }.value

    fun crc32SeededRange(seed: Int, data: ByteArray, offset: Int, length: Int): Long =
        seeded(seed).apply { update(data, offset, length) }.value

    data class BtCrcCheck(val stored: Long, val computed: Long, val ok: Boolean)

    /** `data` excludes the report id but ends with the 4-byte little-endian CRC. */
    fun checkBtInputCrc(reportId: Int, data: ByteArray, seed: Int = SEED_INPUT): BtCrcCheck? {
        if (data.size < 4) return null
        val end = data.size - 4
        val stored = u32le(data, end)
        val computed = seeded(seed).apply {
            update(reportId and 0xff)
            update(data, 0, end)
        }.value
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
