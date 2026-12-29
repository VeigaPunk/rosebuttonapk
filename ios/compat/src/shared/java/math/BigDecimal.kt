package java.math

enum class RoundingMode { HALF_UP, HALF_EVEN, DOWN }

class MathContext(val precision: Int, val mode: RoundingMode = RoundingMode.HALF_UP)

/** [digits], without a sign or a zero in front, times ten to the power of minus [scale]. */
class BigDecimal private constructor(private val negative: Boolean, private val digits: String, private val scale: Int) {
    /** Exactly what the bits of [value] stand for. */
    constructor(value: Double) : this(exact(value))
    constructor(text: String) : this(read(text))
    private constructor(other: BigDecimal) : this(other.negative, other.digits, other.scale)

    fun scale(): Int = scale
    fun unscaledValue(): BigInteger = BigInteger((if (negative) "-" else "") + digits)
    fun signum(): Int = if (digits == "0") 0 else if (negative) -1 else 1

    fun setScale(places: Int, mode: RoundingMode = RoundingMode.HALF_UP): BigDecimal =
        if (places >= scale) make(negative, digits + "0".repeat(if (digits == "0") 0 else places - scale), places) else cut(scale - places, mode)

    fun round(to: MathContext): BigDecimal = if (digits.length <= to.precision) this else cut(digits.length - to.precision, to.mode).let {
        // 99.9 became 100: one digit more than asked for.
        if (it.digits.length > to.precision) it.cut(1, to.mode) else it
    }

    /** Without the last [count] digits. */
    private fun cut(count: Int, mode: RoundingMode): BigDecimal {
        val all = digits.padStart(count + 1, '0')
        val kept = all.dropLast(count)
        val gone = all.takeLast(count)
        val half = gone[0].compareTo('5').let { if (it == 0 && gone.drop(1).any { char -> char != '0' }) 1 else it }
        val up = when (mode) {
            RoundingMode.DOWN -> false
            RoundingMode.HALF_UP -> half >= 0
            RoundingMode.HALF_EVEN -> half > 0 || half == 0 && (kept.last() - '0') % 2 == 1
        }
        return make(negative, if (up) plusOne(kept) else kept, scale - count)
    }

    fun stripTrailingZeros(): BigDecimal {
        if (digits == "0") return make(false, "0", 0)
        val short = digits.trimEnd('0')
        return make(negative, short, scale - (digits.length - short.length))
    }

    fun toPlainString(): String {
        val sign = if (negative) "-" else ""
        if (scale <= 0) return sign + if (digits == "0") "0" else digits + "0".repeat(-scale)
        val all = digits.padStart(scale + 1, '0')
        return sign + all.dropLast(scale) + "." + all.takeLast(scale)
    }

    fun toBigInteger(): BigInteger = BigInteger((if (scale > 0) setScale(0, RoundingMode.DOWN) else this).toPlainString())
    fun toBigIntegerExact(): BigInteger = if (stripTrailingZeros().scale > 0) throw ArithmeticException("Rounding necessary") else toBigInteger()
    fun toDouble(): Double = toPlainString().toDouble()
    override fun toString() = toPlainString()
    override fun equals(other: Any?) = other is BigDecimal && other.negative == negative && other.digits == digits && other.scale == scale
    override fun hashCode() = 31 * digits.hashCode() + scale

    companion object {
        val ZERO = BigDecimal(false, "0", 0)

        private fun make(negative: Boolean, digits: String, scale: Int) = digits.trimStart('0').ifEmpty { "0" }.let { BigDecimal(negative && it != "0", it, scale) }

        private fun plusOne(digits: String): String {
            val nines = digits.takeLastWhile { it == '9' }.length
            val rest = digits.dropLast(nines)
            return (if (rest.isEmpty()) "1" else rest.dropLast(1) + (rest.last() + 1)) + "0".repeat(nines)
        }

        private fun times(digits: String, by: Int): String {
            val out = CharArray(digits.length + 1)
            var carry = 0
            for (at in digits.indices.reversed()) {
                val sum = (digits[at] - '0') * by + carry
                out[at + 1] = '0' + sum % 10
                carry = sum / 10
            }
            out[0] = '0' + carry
            return out.concatToString().trimStart('0').ifEmpty { "0" }
        }

        private fun exact(value: Double): BigDecimal {
            if (!value.isFinite()) throw NumberFormatException("Infinite or NaN")
            val bits = value.toRawBits()
            val field = (bits ushr 52 and 0x7FF).toInt()
            var mantissa = (bits and 0xFFFFFFFFFFFFF) or if (field == 0) 0 else 0x10000000000000
            var power = maxOf(field, 1) - 1075
            if (mantissa == 0L) return ZERO
            while (mantissa and 1 == 0L) {
                mantissa = mantissa shr 1
                power++
            }
            var digits = mantissa.toString()
            // Half of something is five times it with one more place.
            repeat(kotlin.math.abs(power)) { digits = times(digits, if (power < 0) 5 else 2) }
            return BigDecimal(value < 0, digits, maxOf(-power, 0))
        }

        private fun read(text: String): BigDecimal {
            val number = text.lowercase().substringBefore('e')
            val power = text.lowercase().substringAfter('e', "0").removePrefix("+").toInt()
            val whole = number.trimStart('-', '+')
            val part = whole.substringAfter('.', "")
            val digits = whole.substringBefore('.') + part
            if (digits.isEmpty() || digits.any { it !in '0'..'9' }) throw NumberFormatException(text)
            return make(number.startsWith('-'), digits, part.length - power)
        }

        /** The shortest decimal that reads back as the same number. */
        internal fun of(value: Double): BigDecimal = read(value.toString())
        fun valueOf(value: Double): BigDecimal = of(value)
    }
}
