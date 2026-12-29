/**
 * What the JVM gives every Kotlin file without an import. `tools/port.py` adds an import of this package
 * to the Android sources, so that they compile for iPhone as they are.
 */
package opd.jvm

import kotlin.math.pow
import kotlin.reflect.KClass

typealias Volatile = kotlin.concurrent.Volatile
typealias SecurityException = opd.jvm.AccessException

class AccessException(message: String? = null) : RuntimeException(message)

fun interface Runnable {
    fun run()
}

object System {
    fun currentTimeMillis(): Long = kotlin.time.Clock.System.now().toEpochMilliseconds()

    private val start = kotlin.time.TimeSource.Monotonic.markNow()

    fun nanoTime(): Long = start.elapsedNow().inWholeNanoseconds
}

object Charsets {
    val UTF_8 = Charset("UTF-8")
    val US_ASCII = Charset("US-ASCII")
    val ISO_8859_1 = Charset("ISO-8859-1")
}

class Charset internal constructor(private val name: String) {
    fun name() = name
    override fun toString() = name

    internal fun encode(text: String): ByteArray =
        if (name == "UTF-8") text.encodeToByteArray() else ByteArray(text.length) { at -> (if (text[at].code <= top) text[at].code else '?'.code).toByte() }

    internal fun decode(bytes: ByteArray, start: Int, end: Int): String =
        if (name == "UTF-8") bytes.decodeToString(start, end) else CharArray(end - start) { at -> (bytes[start + at].toInt() and 0xFF).let { if (it <= top) it.toChar() else '\uFFFD' } }.concatToString()

    private val top get() = if (name == "US-ASCII") 0x7F else 0xFF
}

fun String.toByteArray(charset: Charset = Charsets.UTF_8): ByteArray = charset.encode(this)
fun ByteArray.toString(charset: Charset): String = charset.decode(this, 0, size)

@Suppress("FunctionName")
fun String(bytes: ByteArray, charset: Charset = Charsets.UTF_8): String = charset.decode(bytes, 0, bytes.size)

@Suppress("FunctionName")
fun String(bytes: ByteArray, offset: Int, length: Int, charset: Charset = Charsets.UTF_8): String = charset.decode(bytes, offset, offset + length)

@Suppress("FunctionName")
fun String(chars: CharArray): String = chars.concatToString()

@Suppress("FunctionName")
fun String(chars: CharArray, offset: Int, length: Int): String = chars.concatToString(offset, offset + length)

fun java.io.File.readText(charset: Charset): String = String(readBytes(), charset)
fun java.io.File.writeText(text: String, charset: Charset) = writeBytes(charset.encode(text))

object Math {
    const val PI = kotlin.math.PI
    fun abs(value: Double) = kotlin.math.abs(value)
    fun abs(value: Float) = kotlin.math.abs(value)
    fun abs(value: Int) = kotlin.math.abs(value)
    fun abs(value: Long) = kotlin.math.abs(value)
    fun min(a: Double, b: Double) = kotlin.math.min(a, b)
    fun min(a: Int, b: Int) = kotlin.math.min(a, b)
    fun min(a: Long, b: Long) = kotlin.math.min(a, b)
    fun max(a: Double, b: Double) = kotlin.math.max(a, b)
    fun max(a: Int, b: Int) = kotlin.math.max(a, b)
    fun max(a: Long, b: Long) = kotlin.math.max(a, b)
    fun floor(value: Double) = kotlin.math.floor(value)
    fun ceil(value: Double) = kotlin.math.ceil(value)

    /** To the even neighbour when it is halfway, which is what Kotlin's own does. */
    fun rint(value: Double) = kotlin.math.round(value)

    /** Halfway goes up, also below zero. */
    fun round(value: Double): Long = if (value.isNaN()) 0 else floor(value).let { if (value - it >= 0.5) it.toLong() + 1 else it.toLong() }
    fun sqrt(value: Double) = kotlin.math.sqrt(value)
    fun hypot(a: Double, b: Double) = kotlin.math.hypot(a, b)
    fun pow(value: Double, by: Double) = value.pow(by)
    fun log(value: Double) = kotlin.math.ln(value)
    fun exp(value: Double) = kotlin.math.exp(value)
    fun sin(value: Double) = kotlin.math.sin(value)
    fun cos(value: Double) = kotlin.math.cos(value)
    fun tan(value: Double) = kotlin.math.tan(value)
    fun acos(value: Double) = kotlin.math.acos(value)
    fun floorDiv(a: Long, b: Long): Long = a.floorDiv(b)
    fun floorDiv(a: Int, b: Int): Int = a.floorDiv(b)
    fun atan2(y: Double, x: Double) = kotlin.math.atan2(y, x)
    fun toRadians(degrees: Double) = degrees / 180.0 * PI
    fun toDegrees(radians: Double) = radians * 180.0 / PI
}

object Character {
    fun charCount(codePoint: Int) = if (codePoint >= 0x10000) 2 else 1
    fun digit(char: Char, radix: Int): Int = char.digitToIntOrNull(radix) ?: -1
    fun isHighSurrogate(char: Char) = char.isHighSurrogate()
    fun isLowSurrogate(char: Char) = char.isLowSurrogate()
}

object Integer {
    fun toHexString(value: Int): String = value.toUInt().toString(16)
}

/** `Object.getClass()`, as far as it is used: the name for a log or a message. */
val Any.javaClass: JavaClass get() = JavaClass(this::class)

class JavaClass(private val type: KClass<*>) {
    val simpleName: String get() = type.simpleName.orEmpty()
    val name: String get() = type.qualifiedName.orEmpty()
}

fun <K : Comparable<K>, V> sortedMapOf(vararg pairs: Pair<K, V>): java.util.TreeMap<K, V> = java.util.TreeMap<K, V>().also { it.putAll(pairs) }

@Suppress("UNUSED_PARAMETER")
fun String.lowercase(locale: java.util.Locale): String = lowercase()

@Suppress("UNUSED_PARAMETER")
fun String.uppercase(locale: java.util.Locale): String = uppercase()

fun java.io.InputStream.buffered(): java.io.BufferedInputStream = this as? java.io.BufferedInputStream ?: java.io.BufferedInputStream(this)
fun String.byteInputStream(): java.io.InputStream = java.io.ByteArrayInputStream(encodeToByteArray())
fun java.io.InputStream.bufferedReader(@Suppress("UNUSED_PARAMETER") charset: Charset = Charsets.UTF_8): java.io.BufferedReader = java.io.BufferedReader(this)
fun ByteArray.inputStream(): java.io.InputStream = java.io.ByteArrayInputStream(this)

fun StringBuilder.delete(start: Int, end: Int): StringBuilder = deleteRange(start, minOf(end, length))

fun Double.toBigDecimal(): java.math.BigDecimal = java.math.BigDecimal.of(this)

fun String.codePointAt(at: Int): Int =
    if (this[at].isHighSurrogate() && at + 1 < length && this[at + 1].isLowSurrogate()) 0x10000 + ((this[at].code - 0xD800) shl 10) + (this[at + 1].code - 0xDC00) else this[at].code

fun StringBuilder.appendCodePoint(codePoint: Int): StringBuilder =
    if (codePoint < 0x10000) append(codePoint.toChar()) else append((0xD800 + ((codePoint - 0x10000) shr 10)).toChar()).append((0xDC00 + ((codePoint - 0x10000) and 0x3FF)).toChar())

/** iOS names no limit up front. This is what a large app gets on Android, and less than what iOS allows. */
class Runtime private constructor() {
    fun maxMemory(): Long = 512L * 1024 * 1024

    companion object {
        private val only = Runtime()
        fun getRuntime() = only
    }
}

/** A pair of surrogates is one code point. */
fun String.codePointCount(start: Int, end: Int): Int = end - start - (start + 1 until end).count { this[it].isLowSurrogate() && this[it - 1].isHighSurrogate() }

fun String.offsetByCodePoints(start: Int, count: Int): Int {
    var at = start
    repeat(count) { at += if (this[at].isHighSurrogate() && at + 1 < length && this[at + 1].isLowSurrogate()) 2 else 1 }
    return at
}
