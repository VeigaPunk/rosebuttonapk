package java.util.zip

class CRC32 {
    private var state = -1
    val value: Long get() = state.inv().toLong() and 0xFFFFFFFF

    fun update(byte: Int) {
        state = TABLE[(state xor byte) and 0xFF] xor (state ushr 8)
    }

    fun update(bytes: ByteArray) = update(bytes, 0, bytes.size)

    fun update(bytes: ByteArray, offset: Int, length: Int) {
        for (at in offset until offset + length) update(bytes[at].toInt())
    }

    fun reset() {
        state = -1
    }

    private companion object {
        val TABLE = IntArray(256) { start -> (0 until 8).fold(start) { sum, _ -> if (sum and 1 == 1) (sum ushr 1) xor 0xEDB88320.toInt() else sum ushr 1 } }
    }
}
