package java.nio

enum class ByteOrder { BIG_ENDIAN, LITTLE_ENDIAN }

/** Numbers in an array of bytes. */
class ByteBuffer private constructor(private val bytes: ByteArray, private var at: Int) {
    private var order = ByteOrder.BIG_ENDIAN

    fun order(order: ByteOrder) = apply { this.order = order }
    fun array() = bytes

    private fun bits(at: Int, size: Int): Long = (0 until size).fold(0L) { sum, i ->
        (sum shl 8) or (bytes[at + if (order == ByteOrder.BIG_ENDIAN) i else size - 1 - i].toLong() and 0xFF)
    }

    private fun put(at: Int, size: Int, value: Long) = apply {
        for (i in 0 until size) bytes[at + if (order == ByteOrder.BIG_ENDIAN) size - 1 - i else i] = (value shr (8 * i)).toByte()
    }

    fun getFloat(at: Int): Float = Float.fromBits(bits(at, 4).toInt())
    fun getInt(at: Int): Int = bits(at, 4).toInt()
    fun getShort(at: Int): Short = bits(at, 2).toShort()
    fun putFloat(value: Float) = putInt(value.toRawBits())
    fun putInt(value: Int) = put(at, 4, value.toLong()).also { at += 4 }
    fun putShort(value: Short) = put(at, 2, value.toLong()).also { at += 2 }
    fun put(value: Byte) = put(at, 1, value.toLong()).also { at += 1 }
    fun put(from: ByteArray) = apply {
        from.copyInto(bytes, at)
        at += from.size
    }

    companion object {
        fun allocate(size: Int) = ByteBuffer(ByteArray(size), 0)
        fun wrap(bytes: ByteArray, offset: Int = 0, @Suppress("UNUSED_PARAMETER") length: Int = bytes.size) = ByteBuffer(bytes, offset)
    }
}
