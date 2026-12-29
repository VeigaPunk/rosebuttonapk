package java.math

/** A whole number of any size to print; to count with it, it has to fit into a Long. */
class BigInteger internal constructor(private val digits: String) : Number(), Comparable<BigInteger> {
    private val value get() = digits.toLongOrNull() ?: if (digits.startsWith("-")) Long.MIN_VALUE else Long.MAX_VALUE
    fun abs() = BigInteger(digits.removePrefix("-"))
    fun signum() = value.compareTo(0)
    override fun compareTo(other: BigInteger) = value.compareTo(other.value)
    override fun toByte() = value.toByte()
    override fun toDouble() = value.toDouble()
    override fun toFloat() = value.toFloat()
    override fun toInt() = value.toInt()
    override fun toLong() = value
    override fun toShort() = value.toShort()
    override fun toString() = digits

    companion object {
        fun valueOf(value: Long) = BigInteger(value.toString())
    }
}
