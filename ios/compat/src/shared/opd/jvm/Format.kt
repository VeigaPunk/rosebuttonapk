package opd.jvm

import java.util.Locale

fun String.format(vararg args: Any?): String = formatted(this, args)

fun String.format(@Suppress("UNUSED_PARAMETER") locale: Locale?, vararg args: Any?): String = formatted(this, args)

fun String.Companion.format(pattern: String, vararg args: Any?): String = formatted(pattern, args)

fun String.Companion.format(@Suppress("UNUSED_PARAMETER") locale: Locale?, pattern: String, vararg args: Any?): String = formatted(pattern, args)

private val PLACE = Regex("""%([-0,+ ]*)(\d+)?(?:\.(\d+))?([dsfxXc%])""")

/** The part of `java.util.Formatter` that the apps use. */
private fun formatted(pattern: String, args: Array<out Any?>): String {
    var next = 0
    return PLACE.replace(pattern) { match ->
        val (flags, width, precision, kind) = match.destructured
        if (kind == "%") return@replace "%"
        val value = args[next++]
        var text = when (kind) {
            "d" -> (value as Number).toLong().toString()
            "f" -> fixed((value as Number).toDouble(), precision.ifEmpty { "6" }.toInt())
            "x", "X" -> hex(value).let { if (kind == "X") it.uppercase() else it }
            else -> value.toString().let { if (precision.isEmpty()) it else it.take(precision.toInt()) }
        }
        if (',' in flags) text = grouped(text)
        if ('+' in flags && !text.startsWith('-')) text = "+$text"
        val size = width.toIntOrNull() ?: 0
        when {
            '-' in flags -> text.padEnd(size)
            '0' in flags -> if (text.startsWith('-')) "-" + text.drop(1).padStart(size - 1, '0') else text.padStart(size, '0')
            else -> text.padStart(size)
        }
    }
}

private fun hex(value: Any?): String = when (value) {
    is Byte -> value.toUByte().toString(16)
    is Short -> value.toUShort().toString(16)
    is Int -> value.toUInt().toString(16)
    is Long -> value.toULong().toString(16)
    else -> error("%x of $value")
}

private fun grouped(text: String): String {
    val sign = if (text.startsWith('-')) "-" else ""
    val whole = text.removePrefix("-").substringBefore('.')
    return sign + whole.reversed().chunked(3).joinToString(",").reversed() + text.removePrefix("-").removePrefix(whole)
}

/** Rounds the shortest decimal form half up, as Java does; C rounds the binary value. */
internal fun fixed(value: Double, places: Int): String {
    if (value.isNaN()) return "NaN"
    if (value.isInfinite()) return if (value > 0) "Infinity" else "-Infinity"
    val negative = value < 0 || (value == 0.0 && 1 / value < 0)
    val shortest = kotlin.math.abs(value).toString()
    val mantissa = shortest.substringBefore('E')
    val exponent = shortest.substringAfter('E', "0").toInt()
    var digits = mantissa.substringBefore('.') + mantissa.substringAfter('.', "")
    var point = mantissa.substringBefore('.').length + exponent
    if (point < 1) {
        digits = "0".repeat(1 - point) + digits
        point = 1
    }
    digits = digits.padEnd(point + places + 1, '0')
    val kept = digits.take(point + places).toCharArray()
    if (digits[point + places] >= '5') {
        var at = kept.lastIndex
        while (at >= 0 && kept[at] == '9') kept[at--] = '0'
        if (at >= 0) kept[at]++ else return sign(negative) + shape("1" + kept.concatToString(), point + 1, places)
    }
    return sign(negative) + shape(kept.concatToString(), point, places)
}

private fun sign(negative: Boolean) = if (negative) "-" else ""

private fun shape(digits: String, point: Int, places: Int): String {
    val whole = digits.take(point).trimStart('0').ifEmpty { "0" }
    return if (places == 0) whole else whole + "." + digits.drop(point)
}
